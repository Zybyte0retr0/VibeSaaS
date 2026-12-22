import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { eraseDueAccount } from '../apps/web/src/account-data.ts';
import { hashToken } from '../apps/web/src/auth.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { exportChunks } from '../apps/web/src/account-data.ts';
import { deviceLabel, registerLegalDocument, consentPurposes } from '../apps/web/src/privacy.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { enableFactor } from './lifecycle-seed.ts';

// Central de privacidade (LGPD, migração 1039). Contas sintéticas, PGlite.
const passphrase = 'test-only-passphrase';

async function setup() {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string>, cookie = '', requestOrigin = origin) => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual',
    headers: { Origin: requestOrigin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0 Safari/537.36' }
  });
  const get = (path: string, cookie = '') => fetch(origin + path, { headers: { Cookie: cookie, 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0' }, redirect: 'manual' });
  async function register(name: string, visible = true) {
    const email = `${name.toLowerCase()}@example.test`;
    const response = await post('/register', { name, email, age: '1', password: passphrase, username: name.toLowerCase() + '-dev', ...(visible ? { visible: '1' } : {}) });
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const { rows: [row] } = await db.query<{ id: string; ws: string }>('SELECT a.id, w.id AS ws FROM account a JOIN workspace w ON w.owner_id=a.id WHERE a.email=$1', [email]);
    return { cookie, token: cookie.split('=')[1], ...row };
  }
  async function otherSession(account: string) {
    const token = randomBytes(32).toString('base64url');
    await db.query('INSERT INTO session (token_hash, account_id) VALUES ($1,$2)', [hashToken(token), account]);
    return 'tb_session=' + token;
  }
  const close = async () => { server.closeAllConnections(); server.close(); await db.close(); };
  return { db, post, get, register, otherSession, close };
}
const protocolOf = (location: string | null) => location!.match(/LGPD-\d{4}-[A-Z0-9]{8}/)![0];

test('migração 1039: histórico de consentimento é imutável e as tabelas nascem vazias', async () => {
  const { db, register, close } = await setup();
  try {
    const ana = await register('Ana');
    const { rows } = await db.query<{ id: string }>('SELECT id::text FROM consent_record WHERE account_id=$1', [ana.id]);
    assert.equal(rows.length, 2, 'cadastro com "visível" gera o registro de visibilidade e a declaração de idade');
    await assert.rejects(db.query('UPDATE consent_record SET granted=false WHERE account_id=$1', [ana.id]), /imutável/);
    await assert.rejects(db.query('DELETE FROM consent_record WHERE account_id=$1', [ana.id]), /imutável/);
    for (const table of ['privacy_request', 'legal_document', 'legal_acceptance']) assert.equal((await db.query(`SELECT 1 FROM ${table}`)).rows.length, 0, table);
    assert.equal((await db.query('SELECT 1 FROM talkbyte_migration WHERE version=1039')).rows.length, 1);
  } finally { await close(); }
});

test('preferências: mudam o comportamento, entram no histórico e não vazam entre contas', async () => {
  const { db, post, get, register, close } = await setup();
  try {
    const ana = await register('Ana');
    const bia = await register('Bia', false);
    assert.equal((await get('/settings/privacy')).status, 401);
    assert.equal((await post('/settings/privacy/preference', { purpose: 'discoverable', choice: 'off' }, ana.cookie, 'http://evil.test')).status, 403);
    assert.equal((await post('/settings/privacy/preference', { purpose: 'outro', choice: 'off' }, ana.cookie)).status, 400);
    assert.equal((await post('/settings/privacy/preference', { purpose: 'discoverable', choice: 'talvez' }, ana.cookie)).status, 400);
    assert.equal((await post('/settings/privacy/preference', { purpose: 'discoverable', choice: 'off' }, ana.cookie)).status, 303);
    assert.equal((await db.query<{ discoverable: boolean }>('SELECT discoverable FROM account WHERE id=$1', [ana.id])).rows[0].discoverable, false);
    assert.equal((await post('/settings/privacy/preference', { purpose: 'presence', choice: 'off' }, ana.cookie)).status, 303);
    assert.equal((await db.query<{ presence_hidden: boolean }>('SELECT presence_hidden FROM account WHERE id=$1', [ana.id])).rows[0].presence_hidden, true);
    // Repetir o mesmo valor não duplica o registro.
    await post('/settings/privacy/preference', { purpose: 'presence', choice: 'off' }, ana.cookie);
    const { rows } = await db.query<{ purpose: string; granted: boolean; version: string }>('SELECT purpose, granted, version FROM consent_record WHERE account_id=$1 ORDER BY id', [ana.id]);
    assert.deepEqual(rows.map(row => [row.purpose, row.granted]), [['discoverable', true], ['age_declaration', true], ['discoverable', false], ['presence', false]]);
    assert(rows.filter(row => row.purpose !== 'age_declaration').every(row => row.version === consentPurposes[row.purpose as keyof typeof consentPurposes].version));
    // Rotas antigas também alimentam o histórico.
    await post('/settings/presence', { presence: 'visible' }, ana.cookie);
    await post('/profile', { username: 'ana-dev', name: 'Ana', visible: '1' }, ana.cookie);
    assert.equal((await db.query('SELECT 1 FROM consent_record WHERE account_id=$1', [ana.id])).rows.length, 6);
    const page = await (await get('/settings/privacy', ana.cookie)).text();
    assert.match(page, /Histórico de preferências/);
    assert.match(page, /Revogado/);
    assert.match(page, /Privacidade e segurança/);
    // Conta alheia: histórico próprio, sem nada da Ana.
    const bianca = await (await get('/settings/privacy', bia.cookie)).text();
    assert.match(bianca, /Ainda não há mudanças registradas|Revogado|Concedido/);
    assert.equal((await db.query('SELECT 1 FROM consent_record WHERE account_id=$1', [bia.id])).rows.length, 2);
    assert.doesNotMatch(bianca, /ana@example\.test/);
  } finally { await close(); }
});

test('sessões: lista com aparelho resumido, encerra uma, nunca a de outra conta nem a atual', async () => {
  const { db, post, get, register, otherSession, close } = await setup();
  try {
    const ana = await register('Ana');
    const bia = await register('Bia');
    const second = await otherSession(ana.id);
    const bianca = await otherSession(bia.id);
    await get('/settings/privacy', ana.cookie);
    const { rows: [mine] } = await db.query<{ device_label: string; last_seen_at: Date | null }>('SELECT device_label, last_seen_at FROM session WHERE token_hash=$1', [hashToken(ana.token)]);
    assert.equal(mine.device_label, 'Firefox em Linux');
    assert(mine.last_seen_at);
    const html = await (await get('/settings/privacy', ana.cookie)).text();
    assert.match(html, /\(esta sessão\)/);
    assert.doesNotMatch(html, /Mozilla|X11|Gecko/, 'o texto bruto do aparelho nunca aparece');
    const ids = (cookieToken: string) => db.query<{ public_id: string }>('SELECT public_id::text FROM session WHERE token_hash=$1', [hashToken(cookieToken)]);
    const secondId = (await ids(second.split('=')[1])).rows[0].public_id;
    const biaId = (await ids(bianca.split('=')[1])).rows[0].public_id;
    const ownId = (await ids(ana.token)).rows[0].public_id;
    assert.equal((await post('/settings/privacy/sessions/revoke', { id: biaId }, ana.cookie)).status, 404);
    assert.equal((await post('/settings/privacy/sessions/revoke', { id: ownId }, ana.cookie)).status, 404);
    assert.equal((await post('/settings/privacy/sessions/revoke', { id: 'x' }, ana.cookie)).status, 404);
    assert.equal((await get('/settings/privacy', bianca)).status, 200, 'sessão da outra conta intacta');
    assert.equal((await post('/settings/privacy/sessions/revoke', { id: secondId }, ana.cookie)).status, 303);
    assert.equal((await get('/settings/privacy', second)).status, 401);
    assert.equal((await get('/settings/privacy', ana.cookie)).status, 200);
    assert.equal((await db.query('SELECT 1 FROM session WHERE token_hash=$1', [hashToken(bianca.split('=')[1])])).rows.length, 1);
  } finally { await close(); }
});

test('deviceLabel resume navegador e sistema sem guardar o texto bruto', () => {
  assert.equal(deviceLabel('Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537'), 'Chrome em Windows');
  assert.equal(deviceLabel('Mozilla/5.0 (Windows NT 10.0) Chrome/120 Edg/120'), 'Edge em Windows');
  assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17) AppleWebKit Safari/604'), 'Safari em iOS');
  assert.equal(deviceLabel(undefined), 'Aparelho desconhecido');
  assert(deviceLabel('x'.repeat(5000)).length <= 80);
});

test('solicitações LGPD: protocolo, prazo de 15 dias, isolamento, workspace e fila só de responsáveis', async () => {
  const { db, post, get, register, close } = await setup();
  const previous = process.env.TALKBYTE_PRIVACY_OFFICERS;
  try {
    const ana = await register('Ana');
    const bia = await register('Bia');
    const dan = await register('Dan');
    process.env.TALKBYTE_PRIVACY_OFFICERS = dan.id;
    await enableFactor(db, dan.id);
    assert.equal((await post('/settings/privacy/requests', { kind: 'access' })).status, 401);
    assert.equal((await post('/settings/privacy/requests', { kind: 'inventado' }, ana.cookie)).status, 400);
    assert.equal((await post('/settings/privacy/requests', { kind: 'access', detail: 'x'.repeat(1501) }, ana.cookie)).status, 400);
    // Workspace alheio: indisponível. O da própria conta vale.
    assert.equal((await post('/settings/privacy/requests', { kind: 'access', scope: 'workspace', workspace: bia.ws }, ana.cookie)).status, 404);
    assert.equal((await post('/settings/privacy/requests', { kind: 'access', scope: 'workspace' }, ana.cookie)).status, 400);
    const created = await post('/settings/privacy/requests', { kind: 'correction', detail: 'Meu e-mail mudou <b>x</b>' }, ana.cookie);
    assert.equal(created.status, 303);
    const protocol = protocolOf(created.headers.get('location'));
    const { rows: [row] } = await db.query<{ days: number; kind: string; status: string }>(
      "SELECT round(extract(epoch FROM due_at - received_at)/86400)::int AS days, kind, status FROM privacy_request WHERE protocol=$1", [protocol]);
    assert.deepEqual(row, { days: 15, kind: 'correction', status: 'received' });
    const html = await (await get(`/settings/privacy/requests/${protocol}`, ana.cookie)).text();
    assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
    assert.doesNotMatch(html, /<b>x<\/b>/);
    // Outra conta não vê nem cancela.
    assert.equal((await get(`/settings/privacy/requests/${protocol}`, bia.cookie)).status, 404);
    assert.equal((await post(`/settings/privacy/requests/${protocol}/withdraw`, {}, bia.cookie)).status, 404);
    assert.doesNotMatch(await (await get('/settings/privacy', bia.cookie)).text(), new RegExp(protocol));
    // Não-responsável não acessa a fila.
    assert.equal((await get('/settings/privacy/queue', ana.cookie)).status, 404);
    assert.equal((await get(`/settings/privacy/queue/${protocol}`, ana.cookie)).status, 404);
    assert.equal((await post(`/settings/privacy/queue/${protocol}/decide`, { decision: 'answered', response: 'Resposta de teste longa.' }, ana.cookie)).status, 404);
    assert.equal((await post(`/settings/privacy/queue/${protocol}/escalate`, {}, ana.cookie)).status, 404);
    // Responsável.
    const queue = await get('/settings/privacy/queue', dan.cookie);
    assert.equal(queue.status, 200);
    assert.match(await queue.text(), new RegExp(protocol));
    assert.equal((await post(`/settings/privacy/queue/${protocol}/decide`, { decision: 'answered', response: 'curta' }, dan.cookie)).status, 400);
    assert.equal((await post(`/settings/privacy/queue/${protocol}/decide`, { decision: 'in_review', response: '' }, dan.cookie)).status, 303);
    assert.equal((await post(`/settings/privacy/queue/${protocol}/escalate`, {}, dan.cookie)).status, 303);
    assert.equal((await post(`/settings/privacy/queue/${protocol}/decide`, { decision: 'answered', response: 'Corrigimos o e-mail conforme pedido.' }, dan.cookie)).status, 303);
    assert.equal((await post(`/settings/privacy/queue/${protocol}/decide`, { decision: 'answered', response: 'Outra resposta qualquer.' }, dan.cookie)).status, 409);
    assert.match(await (await get(`/settings/privacy/requests/${protocol}`, ana.cookie)).text(), /Corrigimos o e-mail/);
    // Trilha de auditoria sem texto.
    const { rows: events } = await db.query<Record<string, unknown>>('SELECT * FROM privacy_request_event ORDER BY id');
    assert.deepEqual(events.map(event => event.action), ['opened', 'status', 'escalated', 'answered']);
    assert.doesNotMatch(JSON.stringify(events), /Corrigimos|e-mail mudou/);
    // Encerrada: o titular não cancela mais.
    assert.equal((await post(`/settings/privacy/requests/${protocol}/withdraw`, {}, ana.cookie)).status, 404);
  } finally { process.env.TALKBYTE_PRIVACY_OFFICERS = previous ?? ''; if (previous === undefined) delete process.env.TALKBYTE_PRIVACY_OFFICERS; await close(); }
});

test('solicitação de dados de workspace: só o dono responde; o titular pode cancelar enquanto aberta', async () => {
  const { db, post, get, register, close } = await setup();
  try {
    const dono = await register('Dono');
    const ana = await register('Ana');
    const xis = await register('Xis');
    await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member')", [dono.ws, ana.id]);
    const created = await post('/settings/privacy/requests', { kind: 'access', scope: 'workspace', workspace: dono.ws }, ana.cookie);
    assert.equal(created.status, 303);
    const protocol = protocolOf(created.headers.get('location'));
    assert.match(await (await get('/settings/privacy', dono.cookie)).text(), new RegExp(protocol));
    const view = await (await get(`/settings/privacy/queue/${protocol}`, dono.cookie)).text();
    assert.doesNotMatch(view, /ana@example\.test/, 'dono não vê o e-mail do titular');
    assert.equal((await get(`/settings/privacy/queue/${protocol}`, xis.cookie)).status, 404);
    assert.equal((await post(`/settings/privacy/queue/${protocol}/decide`, { decision: 'answered', response: 'Resposta indevida de teste.' }, xis.cookie)).status, 404);
    // Dono não escala nem encaminha.
    assert.equal((await post(`/settings/privacy/queue/${protocol}/escalate`, {}, dono.cookie)).status, 404);
    assert.equal((await post(`/settings/privacy/queue/${protocol}/decide`, { decision: 'forwarded', response: 'Encaminhando ao jurídico.' }, dono.cookie)).status, 400);
    assert.equal((await post(`/settings/privacy/queue/${protocol}/decide`, { decision: 'answered', response: 'Enviamos os dados por canal seguro.' }, dono.cookie)).status, 303);
    assert.equal((await db.query<{ status: string }>('SELECT status FROM privacy_request WHERE protocol=$1', [protocol])).rows[0].status, 'answered');
    // Pedido de conta pessoal da Ana não aparece ao dono.
    const own = protocolOf((await post('/settings/privacy/requests', { kind: 'access' }, ana.cookie)).headers.get('location'));
    assert.equal((await get(`/settings/privacy/queue/${own}`, dono.cookie)).status, 404);
    assert.equal((await post(`/settings/privacy/requests/${own}/withdraw`, {}, ana.cookie)).status, 303);
    assert.equal((await db.query<{ status: string }>('SELECT status FROM privacy_request WHERE protocol=$1', [own])).rows[0].status, 'withdrawn');
  } finally { await close(); }
});

test('canal público: código mostrado uma vez, acompanhamento, limite de taxa e sem login', async () => {
  const { db, post, get, close } = await setup();
  try {
    assert.equal((await post('/privacidade/solicitar', { kind: 'access', detail: 'oi' }, '', 'http://evil.test')).status, 403);
    assert.equal((await post('/privacidade/solicitar', { kind: 'nada', detail: 'oi' })).status, 400);
    assert.equal((await post('/privacidade/solicitar', { kind: 'access', detail: 'oi', contact: 'sem-arroba' })).status, 400);
    const created = await post('/privacidade/solicitar', { kind: 'elimination', detail: 'Quero apagar <i>tudo</i>', contact: 'titular@example.test' });
    assert.equal(created.status, 201);
    const text = await created.text();
    const protocol = text.match(/LGPD-\d{4}-[A-Z0-9]{8}/)![0];
    const code = text.match(/aparece só esta vez.*?<code>([\w-]{20})<\/code>/s)![1];
    const { rows: [stored] } = await db.query<{ tracking_hash: string; channel: string }>('SELECT tracking_hash, channel FROM privacy_request WHERE protocol=$1', [protocol]);
    assert.equal(stored.channel, 'public');
    assert.notEqual(stored.tracking_hash, code, 'só o hash do código é guardado');
    assert.equal((await get(`/privacidade/acompanhar?protocol=${protocol}&code=${'A'.repeat(20)}`)).status, 404);
    const tracked = await get(`/privacidade/acompanhar?protocol=${protocol}&code=${code}`);
    assert.equal(tracked.status, 200);
    const body = await tracked.text();
    assert.match(body, /Recebida/);
    assert.doesNotMatch(body, /apagar|titular@example/, 'o acompanhamento não devolve o texto do pedido nem o contato');
    assert.match(await (await get('/privacidade')).text(), /Documentos em validação jurídica/);
    // Taxa: 5 por hora por IP (o primeiro e os inválidos acima já contam quando chegam ao limitador).
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await post('/privacidade/solicitar', { kind: 'access', detail: 'teste' + i })).status);
    assert(statuses.includes(429), String(statuses));
  } finally { await close(); }
});

test('documentos legais: rascunho nunca aparece; versão aprovada aparece e o aceite é registrado', async () => {
  const { db, post, get, register, close } = await setup();
  try {
    const ana = await register('Ana');
    const bia = await register('Bia');
    const draft = await registerLegalDocument(db, { kind: 'privacy_policy', version: '0.1', title: 'Política (minuta)', body: 'MINUTA PENDENTE_DE_VALIDACAO' });
    let page = await (await get('/settings/privacy', ana.cookie)).text();
    assert.match(page, /Documentos em validação jurídica/);
    assert.doesNotMatch(page, /Política \(minuta\)/);
    assert.equal((await get(`/privacidade/documentos/${draft}`)).status, 404);
    assert.equal((await post('/settings/privacy/documents/accept', { id: draft }, ana.cookie)).status, 404);
    await assert.rejects(db.query("UPDATE legal_document SET state='approved' WHERE id=$1", [draft]), /check/i, 'aprovar exige referência e vigência');
    const approved = await registerLegalDocument(db, { kind: 'privacy_policy', version: '1.0', title: 'Política de Privacidade', body: 'Texto <aprovado>',
      state: 'approved', approvalRef: 'parecer-sintetico-1', effectiveFrom: new Date(Date.now() - 1000) });
    page = await (await get('/settings/privacy', ana.cookie)).text();
    assert.match(page, /Política de Privacidade/);
    assert.equal((await post('/settings/privacy/documents/accept', { id: approved }, ana.cookie)).status, 303);
    assert.match(await (await get('/settings/privacy', ana.cookie)).text(), /aceita em/);
    assert.doesNotMatch(await (await get('/settings/privacy', bia.cookie)).text(), /aceita em/, 'o aceite é só de quem aceitou');
    const doc = await (await get(`/privacidade/documentos/${approved}`)).text();
    assert.match(doc, /Texto &lt;aprovado&gt;/);
    // Nova versão substitui a vigente e a anterior vira histórico.
    await registerLegalDocument(db, { kind: 'privacy_policy', version: '2.0', title: 'Política de Privacidade v2', body: 'v2', state: 'approved', approvalRef: 'parecer-2', effectiveFrom: new Date(Date.now() - 500) });
    page = await (await get('/settings/privacy', ana.cookie)).text();
    assert.match(page, /Versões anteriores/);
  } finally { await close(); }
});

test('exportação inclui o histórico e as solicitações; a exclusão limpa consentimentos e textos dos pedidos', async () => {
  const { db, post, register, close } = await setup();
  try {
    const ana = await register('Ana');
    await post('/settings/privacy/preference', { purpose: 'discoverable', choice: 'off' }, ana.cookie);
    const created = await post('/settings/privacy/requests', { kind: 'access', detail: 'Detalhe sensível de teste' }, ana.cookie);
    const protocol = protocolOf(created.headers.get('location'));
    let json = '';
    for await (const chunk of exportChunks(db, ana.id)) json += chunk;
    const data = JSON.parse(json);
    assert.equal(data.consent_history.length, 3, 'inclui a declaração de idade');
    assert.equal(data.privacy_requests[0].protocol, protocol);
    assert.equal(data.sessions[0].device_label !== undefined, true);
    await db.query("UPDATE account SET deletion_requested_at=now()-interval '8 days', deletion_due_at=now()-interval '1 day' WHERE id=$1", [ana.id]);
    assert.deepEqual(await eraseDueAccount(db, ana.id), { ok: true });
    assert.equal((await db.query('SELECT 1 FROM consent_record WHERE account_id=$1', [ana.id])).rows.length, 0);
    const { rows: [request] } = await db.query<{ detail: string | null; status: string; closed_at: Date | null }>('SELECT detail, status, closed_at FROM privacy_request WHERE protocol=$1', [protocol]);
    assert.equal(request.detail, null);
    assert.equal(request.status, 'withdrawn');
    assert(request.closed_at);
    // A trava do histórico volta a valer fora da exclusão.
    assert.equal((await db.query("SELECT current_setting('talkbyte.erasing', true) AS v")).rows[0].v === 'on', false);
  } finally { await close(); }
});
