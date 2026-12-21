import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { AgentSessions } from '../apps/web/src/agent-sessions.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { parseModels, deviceDenial } from '../apps/web/src/integrations.ts';
import { createRemoteSession, transitionRemoteSession } from '../apps/web/src/remote-sessions.ts';
import { requestBridgeStatus } from '../apps/web/src/bridge-requests.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Painel de integrações e política de IA (migração 1061; LGPD-111/032/085/127). Contas sintéticas, PGlite.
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
  const send = (method: string, path: string, fields: Record<string, string | string[]> = {}, cookie = '') => {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) for (const item of [value].flat()) body.append(key, item);
    return fetch(base + path, { method, redirect: 'manual', body: method === 'POST' ? body : undefined,
      headers: { Origin: base, Cookie: cookie, 'User-Agent': chrome, ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) } });
  };
  const jar = (response: Response) => response.headers.getSetCookie().map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
  async function register(name: string) {
    const email = `${name.toLowerCase()}@example.test`;
    const response = await send('POST', '/register', { name, email, age: '1', password: passphrase, username: name.toLowerCase() + '-dev', visible: '1' });
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [email]);
    const { rows: [space] } = await db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [row.id]);
    const { rows: [device] } = await db.query<{ id: string }>("INSERT INTO device (workspace_id, name, token_hash) VALUES ($1, 'Notebook', $2) RETURNING id", [space.id, randomBytes(16).toString('hex')]);
    return { cookie: jar(response), id: row.id, workspace: space.id, device: device.id };
  }
  const close = async () => { server.closeAllConnections(); server.close(); await db.close(); };
  return { db, send, register, close };
}
const allowed = async (db: Database, device: string, op: string, model: string | null) =>
  (await db.query<{ ok: boolean }>('SELECT talkbyte_device_allows($1::uuid, $2, $3) AS ok', [device, op, model])).rows[0].ok;
const audits = async (db: Database, action: string) => (await db.query<{ target_ref: string; actor_id: string }>('SELECT target_ref, actor_id::text FROM audit_event WHERE action = $1', [action])).rows;

test('lista de modelos: separadores, repetidos, vazio, inválido e nuvem', () => {
  assert.equal(parseModels(''), null);
  assert.deepEqual(parseModels('llama3:8b, qwen2.5 ;llama3:8b'), ['llama3:8b', 'qwen2.5']);
  assert.equal(parseModels('bad name!'), undefined);
  assert.equal(parseModels('x-cloud'), undefined);
  assert.equal(parseModels(Array.from({ length: 21 }, (_, i) => 'm' + i).join(',')), undefined);
});

test('sem linha tudo é permitido; permissões por operação e modelo; pausa e política do workspace valem juntas', { timeout: 60000 }, async () => {
  const { db, register, send, close } = await setup();
  try {
    const ana = await register('Ana');
    assert.equal(await allowed(db, ana.device, 'diagnostic', null), true);
    assert.equal(await allowed(db, ana.device, 'generate', 'llama3'), true);
    assert.equal(await allowed(db, ana.device, 'outra', null), false, 'operação desconhecida é negada');
    const save = (fields: Record<string, string | string[]>) => send('POST', '/settings/integrations/permissions', { id: ana.device, ...fields }, ana.cookie);
    assert.equal((await save({ generate: '1', models: 'llama3, qwen2.5' })).status, 303);
    assert.equal(await allowed(db, ana.device, 'diagnostic', null), false, 'diagnóstico desmarcado');
    assert.equal(await allowed(db, ana.device, 'generate', 'llama3'), true);
    assert.equal(await allowed(db, ana.device, 'generate', 'mistral'), false, 'modelo fora da lista');
    assert.equal(await deviceDenial(db, ana.device, 'generate', 'mistral'), 'device');
    assert.equal((await save({ diagnostic: '1', generate: '1', models: '' })).status, 303);
    assert.equal(await allowed(db, ana.device, 'generate', 'mistral'), true);
    assert.equal((await save({ generate: '1', models: 'nome inválido!' })).status, 400);
    // Pausa bloqueia tudo sem apagar as escolhas; retomar volta.
    assert.equal((await send('POST', '/settings/integrations/pause', { id: ana.device, mode: 'pause' }, ana.cookie)).status, 303);
    assert.equal(await allowed(db, ana.device, 'diagnostic', null), false);
    assert.equal(await allowed(db, ana.device, 'generate', 'llama3'), false);
    assert.equal((await send('POST', '/settings/integrations/pause', { id: ana.device, mode: 'resume' }, ana.cookie)).status, 303);
    assert.equal(await allowed(db, ana.device, 'generate', 'llama3'), true);
    // Política do workspace (só o dono, com senha): vence a mais restrita e só atinge a geração.
    const policy = (fields: Record<string, string | string[]>) => send('POST', `/workspace-privacy/ai?workspace=${ana.workspace}`, { password: passphrase, ...fields }, ana.cookie);
    assert.equal((await policy({ enabled: '1', provider: 'ollama', models: 'qwen2.5' })).status, 303);
    assert.equal(await allowed(db, ana.device, 'generate', 'qwen2.5'), true);
    assert.equal(await allowed(db, ana.device, 'generate', 'llama3'), false);
    assert.equal(await deviceDenial(db, ana.device, 'generate', 'llama3'), 'workspace');
    assert.equal(await allowed(db, ana.device, 'diagnostic', null), true);
    assert.equal((await policy({ enabled: '0', models: '' })).status, 303);
    assert.equal(await allowed(db, ana.device, 'generate', 'qwen2.5'), false, 'IA desligada no workspace');
    assert.equal((await policy({ enabled: '1', provider: 'ollama', models: '' })).status, 303);
    assert.equal(await allowed(db, ana.device, 'generate', 'qualquer'), true);
    assert.equal((await policy({ enabled: '1', provider: 'inventado', models: '' })).status, 400);
    assert.equal((await send('POST', `/workspace-privacy/ai?workspace=${ana.workspace}`, { enabled: '0' }, ana.cookie)).status, 403, 'sem senha não grava');
    // Trilha: uma linha por mudança, com o ator.
    assert.equal((await audits(db, 'integration.permission')).length, 2);
    assert.equal((await audits(db, 'integration.pause')).length, 1);
    assert.equal((await audits(db, 'integration.resume')).length, 1);
    assert.equal((await audits(db, 'workspace.ai_policy')).length, 4, 'três mudanças e a tentativa sem senha negada');
    assert.deepEqual((await audits(db, 'integration.pause'))[0], { target_ref: ana.device, actor_id: ana.id });
  } finally { await close(); }
});

test('outra conta não lê nem altera dispositivos e políticas alheios', { timeout: 60000 }, async () => {
  const { db, register, send, close } = await setup();
  try {
    const ana = await register('Ana');
    const beto = await register('Beto');
    const page = await (await send('GET', '/settings/integrations', {}, beto.cookie)).text();
    assert.doesNotMatch(page, new RegExp(ana.device));
    assert.match(page, new RegExp(beto.device));
    const attempt = await send('POST', '/settings/integrations/permissions', { id: ana.device, generate: '1', models: 'x' }, beto.cookie);
    assert.equal(attempt.status, 403);
    assert.equal((await send('POST', '/settings/integrations/pause', { id: ana.device, mode: 'pause' }, beto.cookie)).status, 403);
    assert.equal((await send('POST', '/settings/integrations/revoke', { id: ana.device }, beto.cookie)).status, 404);
    assert.equal((await send('POST', `/workspace-privacy/ai?workspace=${ana.workspace}`, { enabled: '0', password: passphrase }, beto.cookie)).status >= 400, true);
    assert.equal(await allowed(db, ana.device, 'generate', 'm'), true);
    assert.equal((await db.query('SELECT 1 FROM device_permission')).rows.length, 0);
    assert.equal((await send('GET', '/settings/integrations')).status, 401, 'sem sessão não entra');
  } finally { await close(); }
});

test('o servidor aplica a regra em cada passo: abrir, entregar, conceder, despachar, aprovar diagnóstico', { timeout: 60000 }, async () => {
  const { db, register, send, close } = await setup();
  try {
    const ana = await register('Ana');
    const agents = new AgentSessions(db);
    const start = async (model = 'llama3') => { agents.advertise(ana.device, model); return agents.create(ana.id, ana.workspace, ana.device, model, 'oi'); };
    // Modelo fora da lista: nem abre.
    await send('POST', '/settings/integrations/permissions', { id: ana.device, diagnostic: '1', generate: '1', models: 'qwen2.5' }, ana.cookie);
    assert.equal(await start('llama3'), undefined);
    // Permitido abre; a pausa depois da abertura impede a entrega e a concessão (e a tarefa termina negada pela política).
    const job = await start('qwen2.5');
    assert.ok(job);
    assert.ok(await agents.next(ana.device, 'qwen2.5'));
    await send('POST', '/settings/integrations/pause', { id: ana.device, mode: 'pause' }, ana.cookie);
    assert.equal(await agents.next(ana.device, 'qwen2.5'), undefined, 'o prompt não é entregue ao Bridge');
    assert.equal(await agents.issueDispatchGrant(job, ana.device, 'agent.text.generate', 'qwen2.5'), undefined);
    const { rows: [row] } = await db.query<{ state: string; end_reason: string }>('SELECT state, end_reason FROM agent_job WHERE id = $1', [job]);
    assert.deepEqual(row, { state: 'denied', end_reason: 'policy_denied' });
    // Concessão já emitida e depois pausa: o despacho de uso único é recusado.
    await send('POST', '/settings/integrations/pause', { id: ana.device, mode: 'resume' }, ana.cookie);
    const second = await start('qwen2.5');
    assert.ok(second);
    const grant = await agents.issueDispatchGrant(second, ana.device, 'agent.text.generate', 'qwen2.5');
    assert.ok(grant);
    await send('POST', '/settings/integrations/pause', { id: ana.device, mode: 'pause' }, ana.cookie);
    assert.equal(await agents.consumeDispatchGrant(second, ana.device, 'agent.text.generate', 'qwen2.5', grant.token), false);
    await send('POST', '/settings/integrations/pause', { id: ana.device, mode: 'resume' }, ana.cookie);
    assert.equal(await agents.consumeDispatchGrant(second, ana.device, 'agent.text.generate', 'qwen2.5', grant.token), true, 'liberado, a mesma concessão de uso único vale uma vez');
    assert.equal(await agents.consumeDispatchGrant(second, ana.device, 'agent.text.generate', 'qwen2.5', grant.token), false, 'e só uma vez');
    // Diagnóstico: desmarcado, nem sessão remota nem pedido de status.
    await db.query("UPDATE agent_job SET state = 'completed', finished_at = now() WHERE state IN ('pending','running')");
    await send('POST', '/settings/integrations/permissions', { id: ana.device, generate: '1', models: '' }, ana.cookie);
    assert.equal(await createRemoteSession(db, ana.workspace, ana.id, ana.device), undefined);
    assert.equal(await requestBridgeStatus(db, ana.workspace, ana.id, ana.device), false);
    // Aprovação no computador depois de a operação ser desmarcada: recusada; negar continua possível.
    await send('POST', '/settings/integrations/permissions', { id: ana.device, diagnostic: '1', generate: '1', models: '' }, ana.cookie);
    const remote = await createRemoteSession(db, ana.workspace, ana.id, ana.device);
    assert.ok(remote);
    const token = randomBytes(32).toString('base64url');
    await db.query('UPDATE device SET token_hash = $1 WHERE id = $2', [(await import('../apps/web/src/auth.ts')).hashToken(token), ana.device]);
    await send('POST', '/settings/integrations/permissions', { id: ana.device, generate: '1', models: '' }, ana.cookie);
    assert.equal(await transitionRemoteSession(db, token, remote, 1, 'approve'), false);
    assert.equal(await transitionRemoteSession(db, token, remote, 1, 'deny'), true);
  } finally { await close(); }
});

test('rota do agente recusa com mensagem clara; revogar pelo painel; direitos do titular seguem funcionando', { timeout: 60000 }, async () => {
  const { db, register, send, close } = await setup();
  try {
    const ana = await register('Ana');
    await send('POST', '/settings/integrations/pause', { id: ana.device, mode: 'pause' }, ana.cookie);
    const refused = await send('POST', `/agent/start?workspace=${ana.workspace}`, { selection: `${ana.device}|llama3`, prompt: 'oi' }, ana.cookie);
    assert.equal(refused.status, 403);
    assert.match(await refused.text(), /desativado|permissão/);
    assert.equal((await send('POST', `/remote/start?workspace=${ana.workspace}`, { id: ana.device }, ana.cookie)).status, 403);
    // Direitos do titular intactos com o dispositivo pausado.
    assert.equal((await send('GET', '/settings/privacy', {}, ana.cookie)).status, 200);
    assert.equal((await send('POST', '/settings/export', { password: passphrase, mode: 'access' }, ana.cookie)).status, 200);
    // Revogar pelo painel.
    assert.equal((await send('POST', '/settings/integrations/revoke', { id: ana.device }, ana.cookie)).status, 303);
    assert.notEqual((await db.query<{ revoked_at: Date | null }>('SELECT revoked_at FROM device WHERE id = $1', [ana.device])).rows[0].revoked_at, null);
    assert.equal((await audits(db, 'device.revoke')).length, 1);
    assert.equal((await send('POST', '/settings/integrations/permissions', { id: ana.device, generate: '1' }, ana.cookie)).status, 403, 'revogado não se edita');
    assert.equal((await send('GET', '/settings/privacy', {}, ana.cookie)).status, 200);
    const page = await send('GET', '/settings/integrations', {}, ana.cookie);
    assert.match(await page.text(), /Revogado/);
  } finally { await close(); }
});
