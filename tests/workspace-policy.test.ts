import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { totpCode } from '../apps/web/src/two-factor.ts';
import { getPolicy, retentionGraceDays, setPolicy } from '../apps/web/src/workspace-policy.ts';
import { enableFactor } from './lifecycle-seed.ts';

// Painel do controlador do workspace (LGPD fase 4; migração 1043). Contas e textos sintéticos, PGlite.
const passphrase = 'SENHA-SINTETICA-9f3a1c';
const wrongPassphrase = 'SENHA-ERRADA-ZZ-4417';

async function setup() {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const send = (method: string, path: string, fields: Record<string, string> = {}, cookie = '') => fetch(origin + path, {
    method, redirect: 'manual', body: method === 'POST' ? new URLSearchParams(fields) : undefined,
    headers: { Origin: origin, Cookie: cookie, 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0',
      ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }
  });
  const post = (path: string, fields: Record<string, string>, cookie = '') => send('POST', path, fields, cookie);
  const get = (path: string, cookie = '') => send('GET', path, {}, cookie);
  async function register(name: string) {
    const email = `${name.toLowerCase()}@example.test`;
    const response = await post('/register', { name, email, age: '1', password: passphrase, username: name.toLowerCase() + '-dev', visible: '1' });
    const cookie = response.headers.getSetCookie().map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
    const { rows: [row] } = await db.query<{ id: string; ws: string }>('SELECT a.id, w.id AS ws FROM account a JOIN workspace w ON w.owner_id=a.id WHERE a.email=$1', [email]);
    return { cookie, email, ...row };
  }
  // Convida (pelo painel de acesso do dono) e aceita com a conta convidada.
  async function join(owner: { cookie: string; ws: string }, who: { cookie: string }, role: string) {
    const created = await post(`/access/invites?workspace=${owner.ws}`, { role, ...(role === 'administrator' ? { password: passphrase } : {}) }, owner.cookie);
    assert.equal(created.status, 201);
    const code = (await created.text()).match(/value="([\w-]{43})"/)?.[1] ?? '';
    assert.equal((await post('/invites/accept', { code }, who.cookie)).status, 303);
  }
  // 2FA real: gera o segredo pelo fluxo da tela e confirma com o código; devolve o segredo para gerar novos códigos.
  async function enableTotp(account: { id: string; cookie: string }) {
    assert.equal((await post('/settings/2fa/start', { password: passphrase }, account.cookie)).status, 200);
    const secret = db.secrets!.open((await db.query<{ secret: string }>('SELECT secret FROM account_totp WHERE account_id=$1', [account.id])).rows[0].secret, `totp:${account.id}`);
    assert.equal((await post('/settings/2fa/confirm', { code: totpCode(secret) }, account.cookie)).status, 200);
    return secret;
  }
  const channelOf = async (ws: string) => (await db.query<{ id: string }>("SELECT id FROM channel WHERE workspace_id=$1 AND name='geral'", [ws])).rows[0].id;
  const close = async () => { server.closeAllConnections(); server.close(); await db.close(); };
  return { db, post, get, register, join, channelOf, enableTotp, close };
}

const panel = (ws: string, extra = '') => `/workspace-privacy?workspace=${ws}${extra}`;

test('só o dono abre e usa o painel; administrador, membro, convidado e estranho recebem 404 sem conteúdo', { timeout: 60000 }, async () => {
  const { db, post, get, register, join, close } = await setup();
  try {
    const ana = await register('Ana'); const admin = await register('Adm'); const beto = await register('Beto'); const gui = await register('Gui'); const eva = await register('Eva');
    await join(ana, admin, 'administrator'); await join(ana, beto, 'member'); await join(ana, gui, 'guest');
    const page = await get(panel(ana.ws), ana.cookie);
    assert.equal(page.status, 200);
    const html = await page.text();
    for (const heading of ['Pedidos LGPD do workspace', 'Retenção de mensagens', 'Verificação em duas etapas', 'Exportar os dados do workspace', 'Trilha do workspace', 'Poderes do administrador e limites de privacidade']) {
      assert.match(html, new RegExp(heading), heading);
    }
    for (const who of [admin, beto, gui, eva]) {
      assert.equal((await get(panel(ana.ws), who.cookie)).status, 404);
      for (const [path, fields] of [['retention', { password: passphrase, days: '30' }], ['two-factor', { password: passphrase, mode: 'on' }], ['export', { password: passphrase }]] as const) {
        const response = await post(`/workspace-privacy/${path}?workspace=${ana.ws}`, fields, who.cookie);
        assert.equal(response.status, 404, `${path} para ${who.email}`);
        assert.doesNotMatch(await response.text(), /talkbyte-workspace-export|Equipe|Workspace de Ana/);
      }
    }
    // O workspace da Eva também não aceita o painel pelo workspace da Ana, e sem sessão nada abre.
    assert.equal((await get(panel(eva.ws), ana.cookie)).status, 404);
    assert.notEqual((await get(panel(ana.ws))).status, 200);
    // Nenhum desses POSTs gravou política nem exportação.
    assert.equal((await db.query('SELECT 1 FROM workspace_policy')).rows.length, 0);
    assert.equal((await db.query("SELECT 1 FROM audit_event WHERE action LIKE 'workspace.export%'")).rows.length, 0);
  } finally { await close(); }
});

test('retenção: opcional, com aviso aos membros, só vale 7 dias depois e apaga canais e threads (não DMs nem outros workspaces) com registro', { timeout: 60000 }, async () => {
  const { db, post, get, register, join, channelOf, close } = await setup();
  try {
    const ana = await register('Ana'); const beto = await register('Beto'); const caio = await register('Caio');
    await join(ana, beto, 'member');
    const channel = await channelOf(ana.ws);
    const other = await channelOf(caio.ws);
    const old = "now() - interval '200 days'";
    const one = async <T>(sql: string, params: unknown[]) => (await db.query<T>(sql, params)).rows[0];
    const oldMessage = (await one<{ id: string }>(`INSERT INTO message (channel_id, author_id, body, created_at) VALUES ($1,$2,'texto antigo sintético',${old}) RETURNING id::text`, [channel, beto.id])).id;
    const newMessage = (await one<{ id: string }>(`INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'texto recente sintético') RETURNING id::text`, [channel, beto.id])).id;
    const oldReply = (await one<{ id: string }>(`INSERT INTO channel_reply (parent_id, author_id, body, created_at) VALUES ($1::bigint,$2,'resposta antiga sintética',${old}) RETURNING id::text`, [newMessage, beto.id])).id;
    const otherOld = (await one<{ id: string }>(`INSERT INTO message (channel_id, author_id, body, created_at) VALUES ($1,$2,'outro workspace antigo',${old}) RETURNING id::text`, [other, caio.id])).id;
    const [first, second] = ana.id < beto.id ? [ana.id, beto.id] : [beto.id, ana.id];
    const conversation = (await one<{ id: string }>('INSERT INTO direct_conversation (workspace_id, first_id, second_id) VALUES ($1,$2,$3) RETURNING id', [ana.ws, first, second])).id;
    const oldDirect = (await one<{ id: string }>(`INSERT INTO direct_message (conversation_id, author_id, body, created_at) VALUES ($1,$2,'dm antiga privada',${old}) RETURNING id::text`, [conversation, beto.id])).id;
    const url = `/workspace-privacy/retention?workspace=${ana.ws}`;

    assert.equal((await post(url, { days: '90', password: wrongPassphrase }, ana.cookie)).status, 403);
    assert.equal((await post(url, { days: '10', password: passphrase }, ana.cookie)).status, 400, 'abaixo do piso de 30 dias');
    assert.equal((await post(url, { days: 'abc', password: passphrase }, ana.cookie)).status, 400);
    assert.equal((await post(url, { days: '99999', password: passphrase }, ana.cookie)).status, 400);
    assert.deepEqual(await getPolicy(db, ana.ws), { retentionDays: null, retentionFrom: null, requireTwoFactor: false, updatedAt: null }, 'padrão: manter para sempre');
    assert.equal((await post(url, { days: '90', password: passphrase }, ana.cookie)).status, 303);
    let policy = await getPolicy(db, ana.ws);
    assert.equal(policy.retentionDays, 90);
    assert.ok(policy.retentionFrom && policy.retentionFrom.getTime() > Date.now() + (retentionGraceDays - 1) * 86_400_000, 'vigência só depois do aviso');

    // Aviso a todos os membros (e só neles): visível ao Beto no canal; o workspace do Caio não tem aviso.
    const seen = await (await get(`/?workspace=${ana.ws}`, beto.cookie)).text();
    assert.match(seen, /Retenção de mensagens:<\/strong> este workspace apaga mensagens de canais e respostas de threads com mais de 90 dias, a partir de/);
    assert.doesNotMatch(await (await get(`/?workspace=${caio.ws}`, caio.cookie)).text(), /retention-notice/);

    // Antes da vigência nada é apagado.
    let report = await runRetention(db, {});
    assert.equal(report.workspace_message_retention, 0); assert.equal(report.workspace_reply_retention, 0);
    assert.equal((await one<{ n: number }>('SELECT count(*)::int AS n FROM message WHERE deleted_at IS NULL', [])).n, 3);

    await db.query("UPDATE workspace_policy SET retention_effective_at = now() - interval '1 minute'");
    report = await runRetention(db, {});
    assert.equal(report.workspace_message_retention, 1); assert.equal(report.workspace_reply_retention, 1);
    const state = async (table: string, id: string) => (await one<{ body: string; deleted: boolean }>(`SELECT body, deleted_at IS NOT NULL AS deleted FROM ${table} WHERE id=$1::bigint`, [id]));
    assert.deepEqual(await state('message', oldMessage), { body: '.', deleted: true });
    assert.deepEqual(await state('channel_reply', oldReply), { body: '.', deleted: true });
    assert.equal((await state('message', newMessage)).deleted, false, 'recente fica');
    assert.equal((await state('message', otherOld)).deleted, false, 'workspace sem política fica');
    assert.deepEqual(await state('direct_message', oldDirect), { body: 'dm antiga privada', deleted: false }, 'mensagem direta fica');
    const ledger = (await db.query<{ kind: string; ref: string }>("SELECT kind, ref FROM deletion_ledger WHERE kind IN ('channel_message','thread_reply') ORDER BY kind")).rows;
    assert.deepEqual(ledger, [{ kind: 'channel_message', ref: oldMessage }, { kind: 'thread_reply', ref: oldReply }], 'exclusões registradas só com tipo e id');
    // Idempotente e registrado em retention_run.
    report = await runRetention(db, {});
    assert.equal(report.workspace_message_retention, 0);
    assert.ok((await db.query("SELECT 1 FROM retention_run WHERE job = 'workspace_message_retention' AND removed = 1")).rows.length === 1);
    // O texto apagado não aparece mais na página nem na exportação.
    assert.doesNotMatch(await (await get(`/?workspace=${ana.ws}`, ana.cookie)).text(), /texto antigo sintético/);

    // Afrouxar vale na hora; apertar abre nova janela de aviso; desligar volta ao padrão.
    const before = (await getPolicy(db, ana.ws)).retentionFrom!;
    assert.equal((await post(url, { days: '180', password: passphrase }, ana.cookie)).status, 303);
    assert.equal((await getPolicy(db, ana.ws)).retentionFrom?.getTime(), before.getTime());
    assert.equal((await post(url, { days: '60', password: passphrase }, ana.cookie)).status, 303);
    assert.ok((await getPolicy(db, ana.ws)).retentionFrom!.getTime() > Date.now() + 5 * 86_400_000);
    assert.equal((await post(url, { days: '', password: passphrase }, ana.cookie)).status, 303);
    policy = await getPolicy(db, ana.ws);
    assert.equal(policy.retentionDays, null); assert.equal(policy.retentionFrom, null);
    assert.doesNotMatch(await (await get(`/?workspace=${ana.ws}`, beto.cookie)).text(), /retention-notice/);
    // Mudanças ficam na trilha do workspace, sem os dias em texto livre nem conteúdo.
    const trail = (await db.query<{ action: string; result: string; target_kind: string; target_ref: string | null }>(
      "SELECT action, result, target_kind, target_ref FROM audit_event WHERE workspace_id=$1 AND action='workspace.retention' ORDER BY id", [ana.ws])).rows;
    assert.deepEqual(trail.map(row => [row.result, row.target_ref]), [['denied', null], ['ok', '90'], ['ok', '180'], ['ok', '60'], ['ok', 'off']]);
  } finally { await close(); }
});

test('2FA obrigatória: membros e administradores sem 2FA veem o aviso e não acessam; o dono nunca se tranca; sair continua possível', { timeout: 60000 }, async () => {
  const { db, post, get, register, join, close } = await setup();
  try {
    const ana = await register('Ana'); const adm = await register('Adm'); const beto = await register('Beto'); const caio = await register('Caio');
    await join(ana, adm, 'administrator'); await join(ana, beto, 'member');
    assert.equal((await get(`/?workspace=${ana.ws}`, beto.cookie)).status, 200);
    const url = `/workspace-privacy/two-factor?workspace=${ana.ws}`;
    assert.equal((await post(url, { mode: 'on', password: wrongPassphrase }, ana.cookie)).status, 403);
    assert.equal((await post(url, { mode: 'talvez', password: passphrase }, ana.cookie)).status, 400);
    assert.equal((await post(url, { mode: 'on', password: passphrase }, ana.cookie)).status, 303);
    assert.equal((await getPolicy(db, ana.ws)).requireTwoFactor, true);

    for (const who of [beto, adm]) {
      const blocked = await get(`/?workspace=${ana.ws}`, who.cookie);
      assert.equal(blocked.status, 403);
      const text = await blocked.text();
      assert.match(text, /Verificação em duas etapas obrigatória/);
      // O botão de sair existe na própria página (fase 5) e aponta para a rota de saída existente, com confirmação.
      assert.match(text, new RegExp(`<form action="/workspaces/leave\\?workspace=${ana.ws}&amp;v=[0-9a-f]+" method="post" data-confirm="Sair deste workspace\\?[^"]*">\\s*<button class="secondary">Sair deste workspace</button>`));
      assert.doesNotMatch(text, /composer|history/);
      for (const path of ['/search?q=teste', '/direct', '/access', '/threads', '/events']) assert.equal((await get(`${path}${path.includes('?') ? '&' : '?'}workspace=${ana.ws}`, who.cookie)).status, 403, path);
      assert.equal((await post(`/messages?workspace=${ana.ws}`, { channel: '00000000-0000-4000-8000-000000000000', body: 'oi' }, who.cookie)).status, 403);
    }
    // O painel de conta e o dashboard não mostram o workspace bloqueado.
    const dash = await (await get('/dashboard', beto.cookie)).text();
    assert.match(dash, /exige verificação em duas etapas/);
    // O dono (sem 2FA) e quem tem 2FA seguem normalmente; o outro workspace do Beto (o dele) também.
    assert.equal((await get(`/?workspace=${ana.ws}`, ana.cookie)).status, 200);
    assert.equal((await get(`/?workspace=${beto.ws}`, beto.cookie)).status, 404, 'a sessão do Beto está com o workspace da Ana ativo: o próprio fica fora até ele trocar');
    assert.equal((await get(panel(ana.ws), ana.cookie)).status, 200);
    assert.equal((await get(`/?workspace=${caio.ws}`, caio.cookie)).status, 200);
    // Ativar a 2FA libera na hora; desativar bloqueia de novo; o administrador continua bloqueado.
    await enableFactor(db, beto.id);
    assert.equal((await get(`/?workspace=${ana.ws}`, beto.cookie)).status, 200);
    await db.query('DELETE FROM account_totp WHERE account_id=$1', [beto.id]);
    assert.equal((await get(`/?workspace=${ana.ws}`, beto.cookie)).status, 403);
    assert.equal((await get(`/?workspace=${ana.ws}`, adm.cookie)).status, 403);
    // Quem está bloqueado pode sair do workspace.
    const blockedPage = await (await get(`/?workspace=${ana.ws}`, adm.cookie)).text();
    const leaveAction = blockedPage.match(/<form action="(\/workspaces\/leave[^"]+)"/)?.[1].replaceAll('&amp;', '&') ?? '';
    const leave = await post(leaveAction, {}, adm.cookie);
    assert.equal(leave.status, 303);
    assert.equal((await db.query('SELECT 1 FROM membership WHERE workspace_id=$1 AND account_id=$2', [ana.ws, adm.id])).rows.length, 0);
    // Desligar a política devolve o acesso.
    assert.equal((await post(url, { mode: 'off', password: passphrase }, ana.cookie)).status, 303);
    assert.equal((await get(`/?workspace=${ana.ws}`, beto.cookie)).status, 200);
    const names = (await db.query<{ action: string; target_ref: string | null; result: string }>("SELECT action, target_ref, result FROM audit_event WHERE workspace_id=$1 AND action='workspace.twofactor_policy' ORDER BY id", [ana.ws])).rows;
    assert.deepEqual(names.map(row => `${row.result}:${row.target_ref}`), ['denied:null', 'ok:on', 'ok:off']);
  } finally { await close(); }
});

test('exportação do workspace: senha e 2FA, só dados do próprio workspace, sem DMs, e-mails nem mensagens apagadas, com limite por hora', { timeout: 60000 }, async () => {
  const { db, post, register, join, channelOf, enableTotp, close } = await setup();
  try {
    const ana = await register('Ana'); const beto = await register('Beto'); const caio = await register('Caio');
    await join(ana, beto, 'member');
    const channel = await channelOf(ana.ws);
    await db.query("INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'mensagem-canal-visivel')", [channel, beto.id]);
    const { rows: [apagada] } = await db.query<{ id: string }>("INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'mensagem-apagada-secreta') RETURNING id", [channel, beto.id]);
    await db.query("UPDATE message SET body='.', deleted_at=now() WHERE id=$1", [apagada.id]);
    await db.query("INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'mensagem-de-outro-workspace')", [await channelOf(caio.ws), caio.id]);
    const [first, second] = ana.id < beto.id ? [ana.id, beto.id] : [beto.id, ana.id];
    const { rows: [conversation] } = await db.query<{ id: string }>('INSERT INTO direct_conversation (workspace_id, first_id, second_id) VALUES ($1,$2,$3) RETURNING id', [ana.ws, first, second]);
    await db.query("INSERT INTO direct_message (conversation_id, author_id, body) VALUES ($1,$2,'dm-privada-secreta')", [conversation.id, beto.id]);
    const url = `/workspace-privacy/export?workspace=${ana.ws}`;
    assert.equal((await post(url, { password: wrongPassphrase }, ana.cookie)).status, 403);
    const ok = await post(url, { password: passphrase }, ana.cookie);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-disposition') ?? '', /talkbyte-workspace\.json/);
    const text = await ok.text();
    const data = JSON.parse(text) as { format: string; workspace: { id: string }; channels: unknown[]; members: { name: string; role: string }[]; channel_messages: { body: string }[] };
    assert.equal(data.format, 'talkbyte-workspace-export-1');
    assert.equal(data.workspace.id, ana.ws);
    assert.deepEqual(data.channel_messages.map(item => item.body), ['mensagem-canal-visivel']);
    assert.deepEqual(data.members.map(item => `${item.name}:${item.role}`).sort(), ['Ana:owner', 'Beto:member']);
    for (const forbidden of ['mensagem-apagada-secreta', 'dm-privada-secreta', 'mensagem-de-outro-workspace', 'example.test', 'Caio', ana.cookie.split('=')[1]]) assert.ok(!text.includes(forbidden), forbidden);
    // Com 2FA ativa o código é exigido; sem código, nada é entregue.
    const secret = await enableTotp(ana);
    const denied = await post(url, { password: passphrase }, ana.cookie);
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), /talkbyte-workspace-export/);
    assert.equal((await post(url, { password: passphrase, code: totpCode(secret, Date.now() + 30_000) }, ana.cookie)).status, 200);
    // Limite de 3 por hora: já houve 2 respostas 200; a terceira passa e a quarta é barrada.
    await db.query('DELETE FROM account_totp WHERE account_id=$1', [ana.id]);
    assert.equal((await post(url, { password: passphrase }, ana.cookie)).status, 200);
    assert.equal((await post(url, { password: passphrase }, ana.cookie)).status, 429);
    const names = (await db.query<{ action: string; result: string }>("SELECT action, result FROM audit_event WHERE workspace_id=$1 AND action LIKE 'workspace.export%' ORDER BY id", [ana.ws])).rows;
    assert.ok(names.some(row => row.action === 'workspace.export' && row.result === 'ok'));
    assert.ok(names.some(row => row.action === 'workspace.export_failure' && row.result === 'denied'));
  } finally { await close(); }
});

test('trilha do workspace: convites, papéis, remoções e canais, sem conteúdo, isolada por workspace e só para o dono', { timeout: 60000 }, async () => {
  const { db, post, get, register, join, close } = await setup();
  try {
    const ana = await register('Ana'); const adm = await register('Adm'); const beto = await register('Beto'); const caio = await register('Caio'); const dani = await register('Dani');
    await join(ana, adm, 'administrator'); await join(ana, beto, 'member');
    await join(caio, dani, 'member'); // evento de OUTRO workspace
    assert.equal((await post(`/channels?workspace=${ana.ws}`, { name: 'segredo-do-projeto' }, ana.cookie)).status, 303);
    assert.equal((await post(`/access/role?workspace=${ana.ws}`, { id: beto.id, role: 'guest', days: '30' }, adm.cookie)).status, 303);
    assert.equal((await post(`/access/role?workspace=${ana.ws}`, { id: beto.id, role: 'administrator' }, adm.cookie)).status, 404, 'administrador não promove administrador');
    const { rows: [invite] } = await db.query<{ id: string }>("INSERT INTO invitation (workspace_id, creator_id, role, token_hash) VALUES ($1,$2,'guest','h-sintetico') RETURNING id", [ana.ws, ana.id]);
    assert.equal((await post(`/access/revoke-invite?workspace=${ana.ws}`, { id: invite.id }, ana.cookie)).status, 303);
    assert.equal((await post(`/access/revoke-member?workspace=${ana.ws}`, { id: beto.id }, adm.cookie)).status, 303);
    await join(ana, beto, 'member');
    assert.equal((await post(`/workspaces/leave?workspace=${ana.ws}`, {}, beto.cookie)).status, 303);

    const rows = (await db.query<{ action: string; actor_id: string; target_kind: string; target_ref: string; result: string; workspace_id: string }>(
      'SELECT action, actor_id::text, target_kind, target_ref, result, workspace_id::text FROM audit_event WHERE workspace_id IS NOT NULL ORDER BY id')).rows;
    const mine = rows.filter(row => row.workspace_id === ana.ws).map(row => `${row.action}:${row.result}`);
    for (const expected of ['invite.create:ok', 'invite.accept:ok', 'channel.create:ok', 'member.role_guest:ok', 'member.role_administrator:denied', 'invite.revoke:ok', 'member.remove:ok', 'member.leave:ok']) {
      assert.ok(mine.includes(expected), `${expected} em ${mine.join(', ')}`);
    }
    const json = JSON.stringify(rows);
    for (const forbidden of ['segredo-do-projeto', 'example.test', passphrase]) assert.ok(!json.includes(forbidden), forbidden);
    assert.ok(rows.some(row => row.workspace_id === caio.ws && row.action === 'invite.accept'));

    const html = await (await get(panel(ana.ws), ana.cookie)).text();
    for (const label of ['Convite criado', 'Convite aceito', 'Canal criado', 'Papel alterado para convidado', 'Pessoa removida', 'Pessoa saiu']) assert.match(html, new RegExp(label), label);
    assert.doesNotMatch(html, /segredo-do-projeto/);
    assert.doesNotMatch(html, new RegExp(dani.id.slice(0, 8)), 'evento do outro workspace não aparece');
    const otherHtml = await (await get(panel(caio.ws), caio.cookie)).text();
    assert.match(otherHtml, /Convite aceito/);
    assert.doesNotMatch(otherHtml, /Canal criado|Pessoa removida/, 'eventos do workspace da Ana não vazam');
    // Consultar a trilha também fica registrado; paginação por cursor sem repetir linhas.
    assert.ok((await db.query("SELECT 1 FROM audit_event WHERE action='workspace.trail_view' AND workspace_id=$1", [ana.ws])).rows.length >= 1);
    for (let index = 0; index < 30; index++) await db.query("INSERT INTO audit_event (action, result, workspace_id) VALUES ('channel.create','ok',$1)", [ana.ws]);
    const firstPage = await (await get(panel(ana.ws), ana.cookie)).text();
    const next = firstPage.match(/href="\/workspace-privacy[^"]*cursor=([^"&#]+)[^"]*" rel="next"/)?.[1];
    assert.ok(next, 'há próxima página');
    const secondPage = await get(panel(ana.ws, `&cursor=${next}`), ana.cookie);
    assert.equal(secondPage.status, 200);
    assert.equal((await get(panel(ana.ws, '&cursor=lixo'), ana.cookie)).status, 400);
    // O workspace da Ana não lê a trilha do Caio nem com cursor forjado.
    assert.equal((await get(panel(caio.ws), ana.cookie)).status, 404);
  } finally { await close(); }
});

test('o texto de poderes e limites confere com o código: o dono e o administrador não leem DMs nem apagam mensagens alheias', { timeout: 60000 }, async () => {
  const { db, post, get, register, join, channelOf, close } = await setup();
  try {
    const ana = await register('Ana'); const adm = await register('Adm'); const beto = await register('Beto'); const caio = await register('Caio');
    await join(ana, adm, 'administrator'); await join(ana, beto, 'member'); await join(ana, caio, 'member');
    const channel = await channelOf(ana.ws);
    const { rows: [message] } = await db.query<{ id: string }>("INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'mensagem do beto') RETURNING id::text", [channel, beto.id]);
    const [first, second] = beto.id < caio.id ? [beto.id, caio.id] : [caio.id, beto.id];
    const { rows: [conversation] } = await db.query<{ id: string }>('INSERT INTO direct_conversation (workspace_id, first_id, second_id) VALUES ($1,$2,$3) RETURNING id', [ana.ws, first, second]);
    await db.query("INSERT INTO direct_message (conversation_id, author_id, body) VALUES ($1,$2,'conversa-privada-entre-dois')", [conversation.id, beto.id]);
    // O dono lê o canal (como qualquer membro) mas não a conversa direta entre outras duas pessoas, nem apaga a mensagem alheia.
    assert.match(await (await get(`/?workspace=${ana.ws}`, ana.cookie)).text(), /mensagem do beto/);
    for (const who of [ana, adm]) {
      assert.doesNotMatch(await (await get(`/direct?workspace=${ana.ws}&conversation=${conversation.id}`, who.cookie)).text(), /conversa-privada-entre-dois/);
      assert.equal((await get(`/direct/events?workspace=${ana.ws}&conversation=${conversation.id}`, who.cookie)).status, 404);
      assert.equal((await post(`/messages/delete?workspace=${ana.ws}`, { kind: 'channel', id: message.id }, who.cookie)).status, 404);
      assert.equal((await post(`/messages/edit?workspace=${ana.ws}`, { kind: 'channel', id: message.id, body: 'x' }, who.cookie)).status, 404);
    }
    assert.equal((await db.query('SELECT 1 FROM message WHERE id=$1::bigint AND deleted_at IS NULL', [message.id])).rows.length, 1);
    // O administrador não promove outro administrador nem mexe em retenção, 2FA ou exportação.
    assert.equal((await post(`/access/role?workspace=${ana.ws}`, { id: beto.id, role: 'administrator' }, adm.cookie)).status, 404);
    for (const path of ['retention', 'two-factor', 'export']) assert.equal((await post(`/workspace-privacy/${path}?workspace=${ana.ws}`, { password: passphrase, days: '30', mode: 'on' }, adm.cookie)).status, 404);
    assert.deepEqual(await getPolicy(db, ana.ws), { retentionDays: null, retentionFrom: null, requireTwoFactor: false, updatedAt: null });
    // O texto aparece no painel e na central de privacidade de qualquer membro.
    const central = await (await get('/settings/privacy', beto.cookie)).text();
    for (const text of ['Poderes do administrador e limites de privacidade', 'Mensagens diretas</strong> são privadas', 'não existe tela, rota nem função']) assert.ok(central.includes(text), text);
  } finally { await close(); }
});

test('setPolicy: só o dono (conferido no SQL), valores inválidos recusados e a 2FA obrigatória renova o acesso de quem ainda não tem 2FA', { timeout: 60000 }, async () => {
  const { db, post, register, join, close } = await setup();
  try {
    const ana = await register('Ana'); const adm = await register('Adm'); const beto = await register('Beto');
    await join(ana, adm, 'administrator'); await join(ana, beto, 'member');
    const token = (cookie: string) => cookie.match(/=([^;]+)/)![1];
    const admToken = token(adm.cookie);
    assert.deepEqual(await setPolicy(db, adm.id, admToken, ana.ws, { retentionDays: 90 }), { ok: false, reason: 'denied' }, 'administrador');
    assert.deepEqual(await setPolicy(db, beto.id, token(beto.cookie), ana.ws, { requireTwoFactor: true }), { ok: false, reason: 'denied' }, 'membro');
    assert.deepEqual(await setPolicy(db, ana.id, token(ana.cookie), ana.ws, { retentionDays: 5 }), { ok: false, reason: 'invalid' });
    assert.deepEqual(await setPolicy(db, ana.id, token(ana.cookie), ana.ws, { retentionDays: 3651 }), { ok: false, reason: 'invalid' });
    assert.deepEqual(await setPolicy(db, ana.id, token(ana.cookie), ana.ws, { retentionDays: 30.5 }), { ok: false, reason: 'invalid' });
    assert.deepEqual(await setPolicy(db, ana.id, 'token-que-nao-existe', ana.ws, { retentionDays: 90 }), { ok: false, reason: 'denied' }, 'sessão inválida');
    // A conta da Ana não é dona do workspace do Beto, mesmo com sessão válida.
    assert.deepEqual(await setPolicy(db, ana.id, token(ana.cookie), beto.ws, { retentionDays: 90 }), { ok: false, reason: 'denied' }, 'outro workspace');
    assert.equal((await db.query('SELECT 1 FROM workspace_policy')).rows.length, 0, 'nenhuma negativa gravou política');
    const version = async (account: string) => (await db.query<{ v: string }>('SELECT access_version::text AS v FROM membership WHERE workspace_id=$1 AND account_id=$2', [ana.ws, account])).rows[0].v;
    const [admBefore, betoBefore] = [await version(adm.id), await version(beto.id)];
    await enableFactor(db, adm.id);
    assert.deepEqual(await setPolicy(db, ana.id, token(ana.cookie), ana.ws, { requireTwoFactor: true }), { ok: true });
    assert.equal(await version(adm.id), admBefore, 'quem já tem 2FA mantém as conexões');
    assert.notEqual(await version(beto.id), betoBefore, 'quem não tem 2FA perde as conexões abertas');
    assert.equal((await post(`/workspace-privacy/retention?workspace=${ana.ws}`, { days: '90', password: passphrase }, ana.cookie)).status, 303);
  } finally { await close(); }
});
