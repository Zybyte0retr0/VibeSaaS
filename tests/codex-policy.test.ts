import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { AgentSessions } from '../apps/web/src/agent-sessions.ts';
import { hashToken } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { deviceDenial } from '../apps/web/src/integrations.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Provedor codex no servidor (migração 1066): as permissões da fase 8 valem por provedor, sem mudar os anteriores. Contas sintéticas, PGlite.
const passphrase = 'test-only-passphrase';
const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

async function setup() {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const send = (method: string, path: string, fields: Record<string, string | string[]> = {}, cookie = '', headers: Record<string, string> = {}) => {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) for (const item of [value].flat()) body.append(key, item);
    return fetch(base + path, { method, redirect: 'manual', body: method === 'POST' ? body : undefined,
      headers: { Origin: base, Cookie: cookie, 'User-Agent': chrome, ...headers, ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) } });
  };
  const jar = (response: Response) => response.headers.getSetCookie().map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
  async function register(name: string) {
    const email = `${name.toLowerCase()}@example.test`;
    const response = await send('POST', '/register', { name, email, age: '1', password: passphrase, username: name.toLowerCase() + '-dev', visible: '1' });
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [email]);
    const { rows: [space] } = await db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [row.id]);
    const token = randomBytes(32).toString('base64url');
    const { rows: [device] } = await db.query<{ id: string }>("INSERT INTO device (workspace_id, name, token_hash) VALUES ($1, 'Notebook', $2) RETURNING id", [space.id, hashToken(token)]);
    return { cookie: jar(response), id: row.id, workspace: space.id, device: device.id, token };
  }
  const close = async () => { server.closeAllConnections(); server.close(); await db.close(); };
  return { db, send, register, close };
}
const allowed = async (db: Database, device: string, model: string | null, provider: string) =>
  (await db.query<{ ok: boolean }>("SELECT talkbyte_device_allows($1::uuid, 'generate', $2, $3) AS ok", [device, model, provider])).rows[0].ok;
const codex = 'codex';
const claude = 'claude-code';
const scope = 'agent.text.generate';

test('a regra por provedor com o Codex: três provedores separados, desconhecido negado, política e dispositivo valem', { timeout: 60000 }, async () => {
  const { db, register, send, close } = await setup();
  try {
    const ana = await register('Ana');
    for (const provider of ['ollama', claude, codex]) assert.equal(await allowed(db, ana.device, 'default', provider), true, provider);
    assert.equal(await allowed(db, ana.device, 'default', 'cursor'), false, 'provedor fora da lista fechada');
    const policy = (fields: Record<string, string | string[]>) => send('POST', `/workspace-privacy/ai?workspace=${ana.workspace}`, { password: passphrase, ...fields }, ana.cookie);
    assert.equal((await policy({ enabled: '1', provider: ['ollama', claude], models: '' })).status, 303);
    assert.equal(await allowed(db, ana.device, 'default', codex), false, 'política sem Codex nega o Codex');
    assert.equal(await deviceDenial(db, ana.device, 'generate', 'default', codex), 'workspace');
    assert.equal(await allowed(db, ana.device, 'sonnet', claude), true, 'os provedores anteriores seguem iguais');
    assert.equal((await policy({ enabled: '1', provider: codex, models: 'default' })).status, 303);
    assert.equal(await allowed(db, ana.device, 'default', codex), true);
    assert.equal(await allowed(db, ana.device, 'gpt-a', codex), false, 'modelo fora da política do workspace');
    assert.equal(await allowed(db, ana.device, 'default', claude), false);
    assert.equal(await allowed(db, ana.device, 'default', 'ollama'), false);
    assert.equal((await policy({ enabled: '0', provider: codex, models: '' })).status, 303);
    assert.equal(await allowed(db, ana.device, 'default', codex), false, 'IA desligada no workspace');
    assert.equal((await policy({ enabled: '1', provider: ['ollama', claude, codex], models: '' })).status, 303);
    await send('POST', '/settings/integrations/permissions', { id: ana.device, diagnostic: '1', models: '' }, ana.cookie);
    assert.equal(await allowed(db, ana.device, 'default', codex), false, 'operação de geração desativada no dispositivo');
    await send('POST', '/settings/integrations/permissions', { id: ana.device, generate: '1', models: 'gpt-a' }, ana.cookie);
    assert.equal(await allowed(db, ana.device, 'default', codex), false, 'modelo não permitido no dispositivo');
    assert.equal(await allowed(db, ana.device, 'gpt-a', codex), true);
    await send('POST', '/settings/integrations/pause', { id: ana.device, mode: 'pause' }, ana.cookie);
    assert.equal(await allowed(db, ana.device, 'gpt-a', codex), false, 'dispositivo pausado');
    assert.equal((await policy({ enabled: '1', provider: 'inventado', models: '' })).status, 400);
    await assert.rejects(db.query("UPDATE workspace_ai_policy SET providers = ARRAY['inventado']"));
    await assert.rejects(db.query("INSERT INTO agent_job (owner_id, workspace_id, device_id, adapter, model) VALUES ($1,$2,$3,'inventado','m')", [ana.id, ana.workspace, ana.device]));
    const page = await (await send('GET', `/workspace-privacy?workspace=${ana.workspace}`, {}, ana.cookie)).text();
    assert.match(page, /Codex \(CLI logada na conta de quem usa/);
  } finally { await close(); }
});

test('o provedor Codex vem do anúncio do Bridge e vale em cada passo: abrir, entregar, conceder e despachar', { timeout: 60000 }, async () => {
  const { db, register, send, close } = await setup();
  try {
    const ana = await register('Ana');
    const agents = new AgentSessions(db);
    assert.equal(agents.advertise(ana.device, 'default', ana.id, codex), true);
    assert.deepEqual(agents.announced(ana.device), [{ adapter: codex, model: 'default' }]);
    const id = await agents.create(ana.id, ana.workspace, ana.device, 'default', 'MODE:ok');
    assert.ok(id);
    assert.equal((await db.query<{ adapter: string }>('SELECT adapter FROM agent_job WHERE id=$1', [id])).rows[0].adapter, codex);
    assert.equal(await agents.next(ana.device, 'default'), undefined, 'um Bridge do Ollama não recebe o prompt do Codex');
    assert.equal(await agents.next(ana.device, 'default', claude), undefined, 'nem o do Claude Code');
    assert.equal((await agents.next(ana.device, 'default', codex))?.adapter, codex);
    for (const wrong of [undefined, claude] as const) {
      assert.equal(await agents.issueDispatchGrant(id, ana.device, scope, 'default', wrong), undefined, 'concessão com o provedor errado');
    }
    const grant = await agents.issueDispatchGrant(id, ana.device, scope, 'default', codex);
    assert.ok(grant);
    assert.equal(await agents.consumeDispatchGrant(id, ana.device, scope, 'default', grant.token, claude), false, 'despacho com o provedor trocado');
    assert.equal(await agents.consumeDispatchGrant(id, ana.device, scope, 'default', grant.token), false);
    assert.equal(await agents.consumeDispatchGrant(id, ana.device, scope, 'default', grant.token, codex), true);
    assert.equal(await agents.consumeDispatchGrant(id, ana.device, scope, 'default', grant.token, codex), false, 'uso único');
    const dump = JSON.stringify([(await db.query('SELECT * FROM agent_job')).rows, (await db.query('SELECT * FROM agent_job_event')).rows]);
    assert.doesNotMatch(dump, /MODE:ok/, 'texto nunca vai para a auditoria');
    // Provedor trocado entre a abertura e a concessão: a política do workspace passa a excluir o Codex.
    await db.query("UPDATE agent_job SET state='completed', finished_at=now() WHERE state IN ('pending','running')");
    await send('POST', `/workspace-privacy/ai?workspace=${ana.workspace}`, { password: passphrase, enabled: '1', provider: ['ollama', claude], models: '' }, ana.cookie);
    assert.equal(await agents.create(ana.id, ana.workspace, ana.device, 'default', 'oi'), undefined);
    await send('POST', `/workspace-privacy/ai?workspace=${ana.workspace}`, { password: passphrase, enabled: '1', provider: codex, models: '' }, ana.cookie);
    const second = await agents.create(ana.id, ana.workspace, ana.device, 'default', 'oi');
    assert.ok(second);
    await send('POST', `/workspace-privacy/ai?workspace=${ana.workspace}`, { password: passphrase, enabled: '1', provider: 'ollama', models: '' }, ana.cookie);
    assert.equal(await agents.next(ana.device, 'default', codex), undefined);
    assert.equal(await agents.issueDispatchGrant(second, ana.device, scope, 'default', codex), undefined);
    assert.deepEqual((await db.query('SELECT state, end_reason FROM agent_job WHERE id=$1', [second])).rows[0], { state: 'denied', end_reason: 'policy_denied' });
  } finally { await close(); }
});

test('rotas do Bridge com adapter=codex: anúncio, página, concessão, despacho e recusas', { timeout: 60000 }, async () => {
  const { db, register, send, close } = await setup();
  try {
    const ana = await register('Ana');
    const auth = { Authorization: `Bearer ${ana.token}` };
    const next = (fields: Record<string, string>) => send('POST', '/api/bridge/v1/agent/next', fields, '', auth);
    assert.equal((await next({ model: 'default', adapter: codex })).status, 204);
    const page = await (await send('GET', `/agent?workspace=${ana.workspace}`, {}, ana.cookie)).text();
    assert.match(page, /Codex · Notebook/);
    assert.match(page, /sandbox somente leitura, sem comandos/);
    const started = await send('POST', `/agent/start?workspace=${ana.workspace}`, { selection: `${ana.device}|default`, prompt: 'Olá' }, ana.cookie);
    assert.equal(started.status, 303);
    assert.equal((await db.query<{ adapter: string }>('SELECT adapter FROM agent_job')).rows[0].adapter, codex);
    assert.equal((await next({ model: 'default' })).status, 204);
    const job = await (await next({ model: 'default', adapter: codex })).json() as { id: string; adapter: string };
    assert.equal(job.adapter, codex);
    const grant = (fields: Record<string, string>) => send('POST', '/api/bridge/v1/agent/grant', { id: job.id, operation: scope, model: 'default', ...fields }, '', auth);
    assert.equal((await grant({})).status, 409);
    assert.equal((await grant({ adapter: claude })).status, 409, 'escopo de outro provedor não casa');
    const issued = await grant({ adapter: codex });
    assert.equal(issued.status, 200);
    const { token } = await issued.json() as { token: string };
    const dispatch = (fields: Record<string, string>) => send('POST', '/api/bridge/v1/agent/dispatch', { id: job.id, operation: scope, model: 'default', token, ...fields }, '', auth);
    assert.equal((await dispatch({ adapter: claude })).status, 409);
    assert.equal((await dispatch({ adapter: codex })).status, 204);
    assert.equal((await dispatch({ adapter: codex })).status, 409, 'concessão reutilizada');
    await db.query("UPDATE agent_job SET state='completed', finished_at=now() WHERE state IN ('pending','running')");
    await send('POST', `/workspace-privacy/ai?workspace=${ana.workspace}`, { password: passphrase, enabled: '1', provider: 'ollama', models: '' }, ana.cookie);
    const { rows: [chat] } = await db.query<{ id: string }>("SELECT id FROM agent_chat WHERE device_id = $1 AND adapter = $2 AND model = 'default'", [ana.device, codex]);
    const refused = await send('POST', `/agent/start?workspace=${ana.workspace}`, { selection: `${ana.device}|default`, chat: chat.id, prompt: 'Olá' }, ana.cookie);
    assert.equal(refused.status, 403);
    assert.match(await refused.text(), /política de IA/);
  } finally { await close(); }
});

test('a migração 1066 é aditiva: 1065 continua instalada e linhas do Claude Code seguem válidas', { timeout: 60000 }, async () => {
  const { db, close } = await setup();
  try {
    const { rows } = await db.query<{ version: number }>('SELECT version FROM talkbyte_migration WHERE version IN (1065, 1066) ORDER BY version');
    assert.deepEqual(rows.map(row => row.version), [1065, 1066]);
    assert.equal((await db.query<{ ok: boolean }>("SELECT talkbyte_device_allows(gen_random_uuid(), 'generate', 'm', 'claude-code') AS ok")).rows[0].ok, true);
  } finally { await close(); }
});
