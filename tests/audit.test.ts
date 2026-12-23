import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { hashToken } from '../apps/web/src/auth.ts';
import { decodeCursor, ipPrefix, queryTrail } from '../apps/web/src/audit.ts';
import { parseTrustedProxies } from '../apps/web/src/client-ip.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { retentionConfig, runRetention } from '../apps/web/src/retention.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { totpCode } from '../apps/web/src/two-factor.ts';
import { enableFactor } from './lifecycle-seed.ts';

// Trilha de auditoria operacional (LGPD, seção 12; migração 1042). Contas sintéticas, PGlite.
const passphrase = 'SENHA-SINTETICA-9f3a1c';
const wrongPassphrase = 'SENHA-ERRADA-ZZ-4417';
const secretMessage = 'conteudo sintetico de mensagem 7c1d';
const stranger = 'titular-secreto@example.test';

async function setup(trusted?: string, shared?: Awaited<ReturnType<typeof openDatabase>>) {
  const db = shared ?? await openDatabase();
  const server = createTalkByteServer(db, undefined, undefined, undefined, parseTrustedProxies(trusted));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const send = (method: string, path: string, fields: Record<string, string> = {}, cookie = '', extra: Record<string, string> = {}) => fetch(origin + path, {
    method, redirect: 'manual', body: method === 'POST' ? new URLSearchParams(fields) : undefined,
    headers: { Origin: origin, Cookie: cookie, 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0', ...extra,
      ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }
  });
  const post = (path: string, fields: Record<string, string>, cookie = '', extra: Record<string, string> = {}) => send('POST', path, fields, cookie, extra);
  const get = (path: string, cookie = '', extra: Record<string, string> = {}) => send('GET', path, {}, cookie, extra);
  async function register(name: string) {
    const email = `${name.toLowerCase()}@example.test`;
    const response = await post('/register', { name, email, age: '1', password: passphrase, username: name.toLowerCase() + '-dev', visible: '1' });
    const cookie = response.headers.getSetCookie().map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
    const { rows: [row] } = await db.query<{ id: string; ws: string }>('SELECT a.id, w.id AS ws FROM account a JOIN workspace w ON w.owner_id=a.id WHERE a.email=$1', [email]);
    return { cookie, email, ...row };
  }
  const trail = async (action?: string) => (await db.query<{ source: string; actor_id: string | null; action: string; target_kind: string | null; target_ref: string | null;
    result: string; correlation_id: string | null; ip_prefix: string | null }>(`SELECT source, actor_id::text, action, target_kind, target_ref, result, correlation_id::text, ip_prefix
    FROM audit_trail WHERE ($1::text IS NULL OR action = $1) ORDER BY at, source, source_id`, [action ?? null])).rows;
  const close = async () => { server.closeAllConnections(); server.close(); if (!shared) await db.close(); delete process.env.TALKBYTE_PRIVACY_OFFICERS; };
  return { db, post, get, register, trail, origin, close };
}

test('ipPrefix: IPv4 /24, IPv6 /48 e nada para endereço inválido', () => {
  assert.equal(ipPrefix('203.0.113.77'), '203.0.113.0/24');
  assert.equal(ipPrefix('2001:db8:abcd:12:34::1'), '2001:db8:abcd::/48');
  assert.equal(ipPrefix('::1'), '0:0:0::/48');
  assert.equal(ipPrefix('unknown'), null);
  assert.equal(ipPrefix(''), null);
});

test('login, falhas, senha, exportação e exclusão geram eventos com ator, correlação e IP truncado, sem conteúdo', { timeout: 60000 }, async () => {
  const { db, post, register, trail, close } = await setup();
  try {
    const ana = await register('Ana');
    // Falhas: senha errada de conta existente e e-mail desconhecido (o e-mail nunca é gravado).
    assert.equal((await post('/login', { email: ana.email, password: wrongPassphrase })).status, 401);
    const unknown = await post('/login', { email: stranger, password: wrongPassphrase });
    assert.equal(unknown.status, 401);
    const correlation = unknown.headers.get('x-request-id');
    assert.match(correlation ?? '', /^[0-9a-f-]{36}$/);
    const ok = await post('/login', { email: ana.email, password: passphrase });
    assert.equal(ok.status, 303);
    const cookie = ok.headers.getSetCookie()[0].split(';')[0];
    // Mensagem com conteúdo sintético sensível.
    const { rows: [channel] } = await db.query<{ id: string }>('SELECT id FROM channel WHERE workspace_id=$1 LIMIT 1', [ana.ws]);
    assert.equal((await post('/messages', { channel: channel.id, body: secretMessage }, cookie)).status, 303);
    assert.equal((await post('/settings/export', { password: wrongPassphrase }, cookie)).status, 403);
    assert.equal((await post('/settings/export', { password: passphrase }, cookie)).status, 200);
    assert.equal((await post('/settings/password', { current: passphrase, password: 'NOVA-SENHA-SINTETICA-22', confirm: 'NOVA-SENHA-SINTETICA-22' }, cookie)).status, 200);
    assert.equal((await post('/settings/sessions/revoke-others', {}, cookie)).status, 200);
    const rows = await trail();
    const by = (action: string) => rows.filter(row => row.action === action);
    assert.deepEqual(by('login.failure').map(row => [row.actor_id, row.result]), [[ana.id, 'denied'], [null, 'denied']]);
    assert.equal(by('login.failure')[1].correlation_id, correlation, 'a correlação do evento é a do cabeçalho X-Request-Id');
    assert.equal(by('login.success').length, 1);
    assert.equal(by('login.success')[0].actor_id, ana.id);
    assert.equal(by('data.export_failure').length, 1);
    assert.equal(by('data.export').length, 1);
    assert.equal(by('password.change').length, 1);
    assert.equal(by('session.revoke_others').length, 1);
    for (const row of rows.filter(item => item.source === 'audit_event')) assert.equal(row.ip_prefix, '127.0.0.0/24', row.action);
    // Varredura: nada sensível em nenhum registro nem na tela.
    const everything = JSON.stringify([(await db.query('SELECT * FROM audit_event')).rows, (await db.query('SELECT * FROM audit_trail')).rows]);
    for (const text of [passphrase, wrongPassphrase, secretMessage, stranger, ana.email, 'NOVA-SENHA-SINTETICA-22', cookie.split('=')[1], hashToken(cookie.split('=')[1]), '127.0.0.1']) {
      assert.ok(!everything.includes(text), `a trilha contém dado sensível: ${text.slice(0, 12)}`);
    }
  } finally { await close(); }
});

test('2FA: código errado, limite, dispositivo lembrado e desativação entram na trilha', { timeout: 60000 }, async () => {
  const { db, post, register, trail, close } = await setup();
  try {
    const ana = await register('Ana');
    assert.equal((await post('/settings/2fa/start', { password: passphrase }, ana.cookie)).status, 200);
    const secret = db.secrets!.open((await db.query<{ secret: string }>('SELECT secret FROM account_totp WHERE account_id=$1', [ana.id])).rows[0].secret, `totp:${ana.id}`);
    assert.equal((await post('/settings/2fa/confirm', { code: totpCode(secret) }, ana.cookie)).status, 200);
    const login = await post('/login', { email: ana.email, password: passphrase });
    assert.equal(login.headers.get('location'), '/login/code');
    const challenge = login.headers.getSetCookie().map(item => item.split(';')[0]).join('; ');
    assert.equal((await post('/login/code', { mode: 'totp', code: '000000' }, challenge)).status, 401);
    await db.query('UPDATE account_totp SET last_step = 0 WHERE account_id=$1', [ana.id]);
    const done = await post('/login/code', { mode: 'totp', code: totpCode(secret), remember: '1' }, challenge);
    assert.equal(done.status, 303);
    const cookie = done.headers.getSetCookie().map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
    assert.equal((await post('/settings/trusted/remove-all', {}, cookie)).status, 200);
    const rows = await trail();
    const names = rows.map(row => row.action);
    for (const expected of ['twofactor.enable', 'login.code_failure', 'login.success', 'trusted_device.add', 'trusted_device.remove']) assert.ok(names.includes(expected), expected);
    assert.equal(rows.find(row => row.action === 'login.code_failure')!.actor_id, ana.id);
    assert.ok(!JSON.stringify(rows).includes(secret));
  } finally { await close(); }
});

// Os dois cenários usam o mesmo banco (abrir e migrar outro é o custo que estourava o prazo sob carga). O prazo é só contra travamento.
test('IP: só o prefixo, e o X-Forwarded-For só vale com proxy confiável (TALKBYTE_TRUSTED_PROXIES)', { timeout: 180000 }, async t => {
  const shared = await openDatabase();
  t.after(() => shared.close());
  for (const [trusted, name, expected] of [[undefined, 'Ana', '127.0.0.0/24'], ['127.0.0.1', 'Beto', '203.0.113.0/24']] as const) {
    const { db, post, register, close } = await setup(trusted, shared);
    try {
      const ana = await register(name);
      assert.equal((await post('/login', { email: ana.email, password: wrongPassphrase }, '', { 'X-Forwarded-For': '203.0.113.77' })).status, 401);
      const { rows: [row] } = await db.query<{ ip_prefix: string }>("SELECT ip_prefix FROM audit_event WHERE action = 'login.failure' AND actor_id = $1", [ana.id]);
      assert.equal(row.ip_prefix, expected);
      assert.ok(!JSON.stringify((await db.query('SELECT * FROM audit_event')).rows).includes('203.0.113.77'));
    } finally { await close(); }
  }
});

test('a tabela de auditoria não comporta texto livre e é imutável', async () => {
  const { db, close } = await setup();
  try {
    const { rows: columns } = await db.query<{ column_name: string; data_type: string }>("SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'audit_event' ORDER BY ordinal_position");
    assert.deepEqual(columns.map(column => column.column_name), ['id', 'at', 'correlation_id', 'actor_id', 'action', 'target_kind', 'target_ref', 'result', 'ip_prefix', 'workspace_id', 'chain_seq', 'prev_hash', 'row_hash']);
    // Nenhuma coluna de texto livre: as únicas de texto têm formato fechado (CHECK) e workspace_id é uuid (migração 1043).
    assert.equal(columns.find(column => column.column_name === 'workspace_id')?.data_type, 'uuid');
    await assert.rejects(db.query("INSERT INTO audit_event (action, result) VALUES ('texto livre com espaços', 'ok')"));
    await assert.rejects(db.query("INSERT INTO audit_event (action, target_ref, result) VALUES ('login.success', 'mensagem secreta com espaços', 'ok')"));
    await assert.rejects(db.query("INSERT INTO audit_event (action, ip_prefix, result) VALUES ('login.success', '203.0.113.77', 'ok')"), 'IP inteiro não cabe');
    await db.query("INSERT INTO audit_event (action, result, ip_prefix) VALUES ('login.success', 'ok', '203.0.113.0/24')");
    await assert.rejects(db.query("UPDATE audit_event SET result = 'failed'"), /imutável/);
    await assert.rejects(db.query('DELETE FROM audit_event'), /imutável/);
    assert.equal((await db.query('SELECT 1 FROM talkbyte_migration WHERE version=1042')).rows.length, 1);
  } finally { await close(); }
});

test('tela da trilha: só responsável com 2FA; filtros, cursor estável e visualização registrada', { timeout: 120000 }, async () => {
  const { db, post, get, register, trail, close } = await setup();
  try {
    const dan = await register('Dan');
    const ana = await register('Ana');
    process.env.TALKBYTE_PRIVACY_OFFICERS = dan.id;
    assert.equal((await get('/settings/privacy/audit', ana.cookie)).status, 404);
    assert.equal((await get('/settings/privacy/audit')).status, 401);
    assert.equal((await get('/settings/privacy/audit', dan.cookie)).status, 403, 'sem 2FA ativa');
    await enableFactor(db, dan.id);
    // 120 eventos sintéticos espalhados por 3 dias, mais os de moderação e privacidade já unificados pela view.
    await db.query(`INSERT INTO audit_event (at, actor_id, action, target_kind, target_ref, result)
      SELECT now() - make_interval(hours => n), $1::uuid, CASE WHEN n % 3 = 0 THEN 'login.failure' ELSE 'login.success' END, 'account', $1::text, CASE WHEN n % 3 = 0 THEN 'denied' ELSE 'ok' END
      FROM generate_series(1, 120) n`, [ana.id]);
    await db.query("INSERT INTO post_action (actor_id, target_id, post_id, action, detail) VALUES ($1,$2,NULL,'suspend','DETALHE-LIVRE-NAO-EXIBIR')", [dan.id, ana.id]);
    await post('/settings/privacy/requests', { kind: 'access', detail: 'DETALHE-DO-PEDIDO-NAO-EXIBIR' }, ana.cookie);
    const seen = new Set<string>();
    let url = '/settings/privacy/audit';
    let pages = 0;
    for (; url && pages < 10; pages++) {
      const response = await get(url, dan.cookie);
      assert.equal(response.status, 200);
      const html = await response.text();
      assert.doesNotMatch(html, /DETALHE-LIVRE-NAO-EXIBIR|DETALHE-DO-PEDIDO-NAO-EXIBIR/);
      for (const match of html.matchAll(/<time datetime="([^"]+)"/g)) seen.add(match[1] + '|' + pages);
      const next = /href="(\/settings\/privacy\/audit\?[^"]+)" rel="next"/.exec(html)?.[1];
      url = next ? next.replaceAll('&amp;', '&') : '';
    }
    assert.ok(pages >= 3, 'paginou');
    // Cursor percorre todas as linhas sem repetir nem pular.
    let cursor: string | undefined;
    const keys: string[] = [];
    do {
      const page = await queryTrail(db, dan.id, dan.cookie.split("=")[1], { cursor });
      keys.push(...page.rows.map(row => `${row.source}:${row.source_id}`));
      cursor = page.next;
    } while (cursor);
    assert.equal(new Set(keys).size, keys.length, 'sem repetição');
    const { rows: [total] } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM audit_trail');
    assert.equal(keys.length, total.n, 'sem lacunas');
    // Filtros.
    const failures = await queryTrail(db, dan.id, dan.cookie.split("=")[1], { action: 'login.failure', actor: ana.id });
    assert.ok(failures.rows.length >= 40 && failures.rows.every(row => row.action === 'login.failure' && row.actor_id === ana.id));
    const byPrefix = await queryTrail(db, dan.id, dan.cookie.split("=")[1], { actor: ana.id.slice(0, 8) });
    assert.ok(byPrefix.rows.length >= 40 && byPrefix.rows.every(row => row.actor_id === ana.id), 'a tela mostra 8 caracteres e o filtro aceita o começo do id');
    assert.ok((await queryTrail(db, dan.id, dan.cookie.split("=")[1], { action: 'login' })).rows.every(row => row.action.startsWith('login.')));
    assert.ok((await queryTrail(db, dan.id, dan.cookie.split("=")[1], { result: 'denied' })).rows.every(row => row.result === 'denied'));
    const today = new Date().toISOString().slice(0, 10);
    assert.ok((await queryTrail(db, dan.id, dan.cookie.split("=")[1], { from: today, to: today })).rows.every(row => row.at.toISOString().startsWith(today)));
    const sources = new Set((await queryTrail(db, dan.id, dan.cookie.split("=")[1], { action: 'moderation' })).rows.map(row => row.source));
    assert.deepEqual([...sources], ['post_action']);
    assert.ok((await queryTrail(db, dan.id, dan.cookie.split("=")[1], { action: 'privacy.opened' })).rows.length === 1, 'solicitação LGPD unificada');
    // Entradas inválidas viram 400 com a tela, nunca erro 500.
    for (const query of ['action=DROP%20TABLE', 'actor=x', 'actor=abc%25def_', 'correlation=12345', 'from=ontem', 'result=quase', 'correlation=1', 'cursor=bogus', 'from=2026-02-31']) {
      assert.equal((await get('/settings/privacy/audit?' + query, dan.cookie)).status, 400, query);
    }
    assert.throws(() => decodeCursor('ZZ'), /Cursor inválido/);
    // A consulta fica registrada (só a primeira página de cada busca).
    assert.ok((await trail('audit.view')).length >= 1);
    assert.equal((await trail('audit.view'))[0].actor_id, dan.id);
  } finally { await close(); }
});

test('retenção da trilha: desligada por padrão; ligada apaga só o vencido e respeita o piso de 180 dias', { timeout: 60000 }, async () => {
  const { db, register, close } = await setup();
  try {
    const ana = await register('Ana');
    await db.query(`INSERT INTO audit_event (at, actor_id, action, result) VALUES (now() - interval '400 days', $1, 'login.success', 'ok'), (now() - interval '10 days', $1, 'login.success', 'ok')`, [ana.id]);
    assert.equal(retentionConfig({}).auditTrailDays, 0);
    await runRetention(db, {});
    assert.equal((await db.query("SELECT 1 FROM audit_event WHERE action='login.success'")).rows.length, 2, 'padrão: nada apagado');
    assert.equal(retentionConfig({ TALKBYTE_RETENTION_AUDIT_TRAIL_DAYS: '5' }).auditTrailDays, 180, 'piso');
    const report = await runRetention(db, { TALKBYTE_RETENTION_AUDIT_TRAIL_DAYS: '180' });
    assert.equal(report.audit_trail, 1);
    assert.equal((await db.query("SELECT 1 FROM audit_event WHERE action='login.success'")).rows.length, 1);
    await assert.rejects(db.query('DELETE FROM audit_event'), /imutável/, 'fora do job, o gatilho continua recusando');
  } finally { await close(); }
});
