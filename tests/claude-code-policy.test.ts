import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { AgentSessions } from '../apps/web/src/agent-sessions.ts';
import { hashToken } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { deviceDenial } from '../apps/web/src/integrations.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Provedor claude-code no servidor (migração 1065): as permissões da fase 8 valem por provedor. Contas sintéticas, PGlite.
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
const claude = 'claude-code';
const scope = 'agent.text.generate';

test('a regra por provedor: Ollama e Claude Code separados, provedor desconhecido negado, forma antiga igual ao Ollama', { timeout: 60000 }, async () => {
  const { db, register, send, close } = await setup();
  try {
    const ana = await register('Ana');
    assert.equal(await allowed(db, ana.device, 'sonnet', claude), true);
    assert.equal(await allowed(db, ana.device, 'sonnet', 'ollama'), true);
    assert.equal(await allowed(db, ana.device, 'sonnet', 'cursor'), false, 'provedor fora da lista fechada');
    assert.equal((await db.query<{ ok: boolean }>("SELECT talkbyte_device_allows($1::uuid, 'generate', 'm') AS ok", [ana.device])).rows[0].ok, true);
    const policy = (fields: Record<string, string | string[]>) => send('POST', `/workspace-privacy/ai?workspace=${ana.workspace}`, { password: passphrase, ...fields }, ana.cookie);
    assert.equal((await policy({ enabled: '1', provider: 'ollama', models: '' })).status, 303);
    assert.equal(await allowed(db, ana.device, 'sonnet', claude), false, 'política só com Ollama nega o Claude Code');
    assert.equal(await deviceDenial(db, ana.device, 'generate', 'sonnet', claude), 'workspace');
    assert.equal(await allowed(db, ana.device, 'llama3', 'ollama'), true);
    assert.equal((await policy({ enabled: '1', provider: claude, models: 'sonnet' })).status, 303);
    assert.equal(await allowed(db, ana.device, 'sonnet', claude), true);
    assert.equal(await allowed(db, ana.device, 'opus', claude), false, 'modelo fora da política do workspace');
    assert.equal(await allowed(db, ana.device, 'sonnet', 'ollama'), false);
    assert.equal((await policy({ enabled: '0', provider: claude, models: '' })).status, 303);
    assert.equal(await allowed(db, ana.device, 'sonnet', claude), false, 'IA desligada no workspace');
    assert.equal((await policy({ enabled: '1', provider: ['ollama', claude], models: '' })).status, 303);
    // Operação e modelo no dispositivo valem para o Claude Code também.
    await send('POST', '/settings/integrations/permissions', { id: ana.device, diagnostic: '1', models: '' }, ana.cookie);
    assert.equal(await allowed(db, ana.device, 'sonnet', claude), false, 'geração desativada no dispositivo');
    await send('POST', '/settings/integrations/permissions', { id: ana.device, generate: '1', models: 'haiku' }, ana.cookie);
    assert.equal(await allowed(db, ana.device, 'sonnet', claude), false, 'modelo não permitido no dispositivo');
    assert.equal(await allowed(db, ana.device, 'haiku', claude), true);
    await send('POST', '/settings/integrations/pause', { id: ana.device, mode: 'pause' }, ana.cookie);
    assert.equal(await allowed(db, ana.device, 'haiku', claude), false, 'dispositivo pausado');
    assert.equal((await policy({ enabled: '1', provider: 'inventado', models: '' })).status, 400);
    await assert.rejects(db.query("UPDATE workspace_ai_policy SET providers = ARRAY['inventado']"));
    await assert.rejects(db.query("UPDATE agent_job SET adapter = 'inventado'").then(() => db.query("INSERT INTO agent_job (owner_id, workspace_id, device_id, adapter, model) VALUES ($1,$2,$3,'inventado','m')", [ana.id, ana.workspace, ana.device])));
  } finally { await close(); }
});

test('o adaptador do job vem do anúncio do Bridge e vale em cada passo: abrir, entregar, conceder e despachar', { timeout: 60000 }, async () => {
  const { db, register, send, close } = await setup();
  try {
    const ana = await register('Ana');
    const agents = new AgentSessions(db);
    assert.equal(agents.advertise(ana.device, 'sonnet', ana.id, claude), true);
    assert.deepEqual(agents.announced(ana.device), [{ adapter: claude, model: 'sonnet' }]);
    const id = await agents.create(ana.id, ana.workspace, ana.device, 'sonnet', 'MODE:ok');
    assert.ok(id);
    assert.equal((await db.query<{ adapter: string }>('SELECT adapter FROM agent_job WHERE id=$1', [id])).rows[0].adapter, claude);
    assert.equal(await agents.next(ana.device, 'sonnet'), undefined, 'um Bridge do Ollama não recebe o prompt do Claude Code');
    const delivered = await agents.next(ana.device, 'sonnet', claude);
    assert.equal(delivered?.adapter, claude);
    assert.equal(await agents.issueDispatchGrant(id, ana.device, scope, 'sonnet'), undefined, 'concessão com o provedor errado');
    const grant = await agents.issueDispatchGrant(id, ana.device, scope, 'sonnet', claude);
    assert.ok(grant);
    assert.equal(await agents.consumeDispatchGrant(id, ana.device, scope, 'sonnet', grant.token), false, 'despacho com o provedor errado');
    assert.equal(await agents.consumeDispatchGrant(id, ana.device, scope, 'sonnet', grant.token, claude), true);
    assert.equal(await agents.consumeDispatchGrant(id, ana.device, scope, 'sonnet', grant.token, claude), false, 'uso único');
    // Persistência: nada do prompt nas tabelas de auditoria.
    const dump = JSON.stringify([(await db.query('SELECT * FROM agent_job')).rows, (await db.query('SELECT * FROM agent_job_event')).rows]);
    assert.doesNotMatch(dump, /MODE:ok/);
    // Política do workspace que não inclui o Claude Code: nem abre, e a tarefa pendente termina negada.
    await db.query("UPDATE agent_job SET state='completed', finished_at=now() WHERE state IN ('pending','running')");
    await send('POST', `/workspace-privacy/ai?workspace=${ana.workspace}`, { password: passphrase, enabled: '1', provider: 'ollama', models: '' }, ana.cookie);
    assert.equal(await agents.create(ana.id, ana.workspace, ana.device, 'sonnet', 'oi'), undefined);
    await send('POST', `/workspace-privacy/ai?workspace=${ana.workspace}`, { password: passphrase, enabled: '1', provider: ['ollama', claude], models: '' }, ana.cookie);
    const second = await agents.create(ana.id, ana.workspace, ana.device, 'sonnet', 'oi');
    assert.ok(second);
    await send('POST', `/workspace-privacy/ai?workspace=${ana.workspace}`, { password: passphrase, enabled: '1', provider: 'ollama', models: '' }, ana.cookie);
    assert.equal(await agents.next(ana.device, 'sonnet', claude), undefined);
    assert.equal(await agents.issueDispatchGrant(second, ana.device, scope, 'sonnet', claude), undefined);
    assert.deepEqual((await db.query('SELECT state, end_reason FROM agent_job WHERE id=$1', [second])).rows[0], { state: 'denied', end_reason: 'policy_denied' });
  } finally { await close(); }
});

test('rotas do Bridge: anúncio e escopo com adapter; valor inválido é recusado; padrão continua Ollama', { timeout: 60000 }, async () => {
  const { db, register, send, close } = await setup();
  try {
    const ana = await register('Ana');
    const auth = { Authorization: `Bearer ${ana.token}` };
    const next = (fields: Record<string, string>) => send('POST', '/api/bridge/v1/agent/next', fields, '', auth);
    assert.equal((await next({ model: 'sonnet', adapter: 'cursor' })).status, 400);
    assert.equal((await next({ model: 'sonnet', adapter: claude })).status, 204);
    // Página do agente: o provedor aparece e a mensagem inicia um job do Claude Code com a regra aplicada.
    const page = await (await send('GET', `/agent?workspace=${ana.workspace}`, {}, ana.cookie)).text();
    assert.match(page, /Claude Code · Notebook/);
    assert.match(page, /sem ferramentas nem acesso a arquivos/);
    const started = await send('POST', `/agent/start?workspace=${ana.workspace}`, { selection: `${ana.device}|sonnet`, prompt: 'Olá' }, ana.cookie);
    assert.equal(started.status, 303);
    assert.equal((await db.query<{ adapter: string }>('SELECT adapter FROM agent_job')).rows[0].adapter, claude);
    // O Bridge do Ollama (sem o campo adapter) nem enxerga a tarefa; o do Claude Code recebe com o provedor no envelope.
    assert.equal((await next({ model: 'sonnet' })).status, 204);
    assert.equal((await next({ model: 'sonnet', adapter: claude })).status, 200);
    const job = await (await next({ model: 'sonnet', adapter: claude })).json() as { id: string; adapter: string; prompt: string };
    assert.equal(job.adapter, claude);
    const grant = (fields: Record<string, string>) => send('POST', '/api/bridge/v1/agent/grant', { id: job.id, operation: scope, model: 'sonnet', ...fields }, '', auth);
    assert.equal((await grant({})).status, 409, 'sem o adapter, o escopo é do Ollama e não casa');
    const issued = await grant({ adapter: claude });
    assert.equal(issued.status, 200);
    const { token } = await issued.json() as { token: string };
    const dispatch = (fields: Record<string, string>) => send('POST', '/api/bridge/v1/agent/dispatch', { id: job.id, operation: scope, model: 'sonnet', token, ...fields }, '', auth);
    assert.equal((await dispatch({})).status, 409);
    assert.equal((await dispatch({ adapter: claude })).status, 204);
    assert.equal((await dispatch({ adapter: claude })).status, 409, 'concessão reutilizada');
    assert.equal((await grant({ adapter: 'cursor' })).status, 400);
    // Política que nega o Claude Code: a tela recusa com a mensagem do workspace.
    await db.query("UPDATE agent_job SET state='completed', finished_at=now() WHERE state IN ('pending','running')");
    await send('POST', `/workspace-privacy/ai?workspace=${ana.workspace}`, { password: passphrase, enabled: '1', provider: 'ollama', models: '' }, ana.cookie);
    const { rows: [chat] } = await db.query<{ id: string }>("SELECT id FROM agent_chat WHERE device_id = $1 AND adapter = $2 AND model = 'sonnet'", [ana.device, claude]);
    const refused = await send('POST', `/agent/start?workspace=${ana.workspace}`, { selection: `${ana.device}|sonnet`, chat: chat.id, prompt: 'Olá' }, ana.cookie);
    assert.equal(refused.status, 403);
    assert.match(await refused.text(), /política de IA/);
  } finally { await close(); }
});
