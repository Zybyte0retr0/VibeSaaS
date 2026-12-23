import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createSession, hashPassword, hashToken } from '../apps/web/src/auth.ts';
import { listDevices, maxDevices, newPairing, pairDevice, revokeDevices } from '../apps/web/src/bridge.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Rotação, janela de sobreposição, reuso e inatividade do token do Bridge. Contas e dispositivos sintéticos.
const directory = await mkdtemp(join(tmpdir(), 'talkbyte-rotation-'));
process.env.TALKBYTE_BRIDGE_DIR = directory;
const bridge = pathToFileURL(resolve('apps/bridge') + '/');
const { openCredential, readDevice, writeDevice } = await import(new URL('private-device.mjs', bridge).href);
after(() => rm(directory, { recursive: true, force: true }));

const fresh = () => randomBytes(32).toString('base64url');

async function harness() {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const { rows: [owner] } = await db.query<{ id: string }>(
    "INSERT INTO account (email, name, password, username) VALUES ('r@example.test','R',$1,'r-dev') RETURNING id", [await hashPassword('test-only-passphrase')]);
  const { rows: [space] } = await db.query<{ id: string }>("INSERT INTO workspace (owner_id, name) VALUES ($1,'W') RETURNING id", [owner.id]);
  await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [space.id]);
  const api = (path: string, token: string, fields: Record<string, string> = {}) => fetch(origin + '/api/bridge/v1/' + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: new URLSearchParams(fields)
  });
  const pair = async (name = 'PC') => {
    const code = await newPairing(db, space.id, owner.id, await createSession(db, owner.id), { password: 'test-only-passphrase' });
    assert(code && code !== 'limit');
    const device = await pairDevice(db, code.code, name);
    assert(device && device !== 'limit');
    return device;
  };
  const due = (id: string) => db.query("UPDATE device SET token_issued_at = clock_timestamp() - interval '8 days' WHERE id = $1", [id]);
  const closeWindow = () => db.query("UPDATE device_retired_token SET accept_until = clock_timestamp() - interval '1 second'");
  const close = async () => { server.close(); server.closeAllConnections(); await db.close(); };
  return { db, origin, api, pair, due, closeWindow, close, owner: owner.id, workspace: space.id };
}

const row = async (db: Database, id: string) => (await db.query<{ token_hash: string; revoked_at: Date | null; revoke_reason: string | null }>(
  'SELECT token_hash, revoked_at, revoke_reason FROM device WHERE id = $1', [id])).rows[0];

test('troca só quando vence, é repetível, o anterior entra na janela e não escolhe o próximo', async () => {
  const h = await harness();
  try {
    const { id, token } = await h.pair();
    const next = fresh();
    assert.deepEqual(await (await h.api('rotate', token)).json(), { due: false, applied: false });
    assert.deepEqual(await (await h.api('rotate', token, { next })).json(), { due: false, applied: false });
    assert.equal((await row(h.db, id)).token_hash, hashToken(token));
    await h.due(id);
    assert.deepEqual(await (await h.api('rotate', token)).json(), { due: true, applied: false });
    assert.equal((await h.api('rotate', token, { next: 'curto' })).status, 400);
    assert.deepEqual(await (await h.api('rotate', token, { next })).json(), { due: false, applied: true });
    // Resposta perdida: repetir com o antigo ou com o novo não muda nada.
    for (const presented of [token, next]) assert.deepEqual(await (await h.api('rotate', presented, { next })).json(), { due: false, applied: true });
    assert.equal((await h.api('rotate', token, { next: fresh() })).status, 409);
    // Dentro da janela os dois atendem, em todas as famílias de rota.
    for (const presented of [token, next]) {
      assert.equal((await h.api('heartbeat', presented)).status, 204);
      assert.equal((await h.api('requests/next', presented)).status, 204);
      assert.equal((await h.api('sessions/next', presented)).status, 204);
      assert.equal((await h.api('agent/next', presented, { model: 'fixture-local' })).status, 204);
    }
    assert.equal((await row(h.db, id)).revoked_at, null);
  } finally { await h.close(); }
});

test('reuso fora da janela revoga o dispositivo, avisa uma única vez e o token novo também deixa de valer', async () => {
  const h = await harness();
  try {
    const { id, token } = await h.pair('Notebook');
    const next = fresh();
    await h.due(id);
    await h.api('rotate', token, { next });
    await h.closeWindow();
    const [first, second] = await Promise.all([h.api('agent/next', token, { model: 'fixture-local' }), h.api('heartbeat', token)]);
    assert.deepEqual([first.status, second.status], [401, 401]);
    const device = await row(h.db, id);
    assert.ok(device.revoked_at);
    assert.equal(device.revoke_reason, 'token_reuse');
    assert.equal((await h.api('heartbeat', next)).status, 401);
    const { rows: alerts } = await h.db.query<{ kind: string; detail: string }>('SELECT kind, detail FROM security_alert WHERE account_id = $1', [h.owner]);
    assert.deepEqual(alerts, [{ kind: 'bridge_reuse', detail: 'Computador: Notebook' }]);
    // Um token qualquer, nunca emitido, não revoga nada.
    const other = await h.pair('Outro');
    assert.equal((await h.api('heartbeat', fresh())).status, 401);
    assert.equal((await row(h.db, other.id)).revoked_at, null);
  } finally { await h.close(); }
});

test('90 dias sem contato: deixa de valer, aparece na tela, libera a vaga; revogado não troca', async () => {
  const h = await harness();
  try {
    const { id, token } = await h.pair();
    await h.db.query("UPDATE device SET active_at = clock_timestamp() - interval '89 days' WHERE id = $1", [id]);
    assert.ok((await listDevices(h.db, h.workspace, h.owner))[0].expiresSoon);
    await h.db.query("UPDATE device SET active_at = clock_timestamp() - interval '91 days' WHERE id = $1", [id]);
    for (const path of ['heartbeat', 'rotate', 'agent/next']) assert.equal((await h.api(path, token, { model: 'fixture-local' })).status, 401, path);
    assert.equal((await listDevices(h.db, h.workspace, h.owner))[0].expired, true);
    for (let index = 0; index < maxDevices; index++) await h.pair('PC ' + index);
    const other = (await listDevices(h.db, h.workspace, h.owner)).find(item => item.id !== id)!;
    const second = await h.db.query<{ id: string }>('SELECT id FROM device WHERE id = $1', [other.id]);
    await revokeDevices(h.db, h.workspace, h.owner, second.rows[0].id);
    const { token: live, id: liveId } = await h.pair('Revogado');
    await revokeDevices(h.db, h.workspace, h.owner, liveId);
    assert.equal((await h.api('rotate', live, { next: fresh() })).status, 401);
  } finally { await h.close(); }
});

test('Bridge antigo continua funcionando e a tela pede atualização; o novo não', async () => {
  const h = await harness();
  try {
    const old = await h.pair('Antigo');
    const current = await h.pair('Novo');
    await h.db.query("UPDATE device SET token_issued_at = clock_timestamp() - interval '8 days', active_at = clock_timestamp() - interval '2 minutes'");
    assert.equal((await h.api('agent/next', old.token, { model: 'fixture-local' })).status, 204);
    assert.equal((await h.api('heartbeat', old.token)).status, 204);
    await h.api('rotate', current.token);
    await h.api('heartbeat', current.token);
    const devices = await listDevices(h.db, h.workspace, h.owner);
    assert.equal(devices.find(item => item.id === old.id)!.outdated, true);
    assert.equal(devices.find(item => item.id === current.id)!.outdated, false);
  } finally { await h.close(); }
});

// Servidor simulado para quedas em cada ponto da troca.
function fakeServer(token: string) {
  const state = { current: token, previous: '', applied: 0, fail: '' as '' | 'before' | 'after' };
  const answer = (status: number, body?: object) => new Response(body ? JSON.stringify(body) : null, { status });
  const send = async (_origin: string, presented: string, fields: { next?: string }) => {
    if (presented !== state.current && presented !== state.previous) return answer(401);
    if (!fields.next) return answer(200, { due: state.current === token, applied: false });
    if (state.fail === 'before') throw new Error('rede caiu antes');
    if (state.current !== fields.next) {
      if (presented !== state.current) return answer(409);
      [state.previous, state.current] = [state.current, fields.next];
      state.applied++;
    }
    if (state.fail === 'after') throw new Error('resposta perdida');
    return answer(200, { due: false, applied: true });
  };
  return { state, send };
}

async function pairedFile() {
  await rm(join(directory, 'device.json'), { force: true });
  const token = fresh();
  await writeDevice('http://127.0.0.1:1', token);
  return token;
}

const unix = { skip: process.platform === 'win32' ? 'DPAPI coberto em windows-compat' : false };

for (const fail of ['before', 'after'] as const) {
  test(`queda ${fail === 'before' ? 'antes de o servidor aplicar' : 'depois, com a resposta perdida'}: o próximo processo resolve sem perder a credencial`, unix, async () => {
    const token = await pairedFile();
    const server = fakeServer(token);
    server.state.fail = fail;
    await openCredential(server.send).rotate();
    const pending = await readDevice();
    assert.equal(pending.token, token);
    assert.ok(pending.next, 'o token novo foi gravado antes de ir ao servidor');
    server.state.fail = '';
    const restarted = await openCredential(server.send).current();
    assert.equal(restarted.token, pending.next);
    assert.equal(server.state.current, pending.next);
    assert.equal(server.state.applied, 1);
    assert.deepEqual(await readDevice(), { origin: 'http://127.0.0.1:1', token: pending.next });
  });
}

test('vários adaptadores: uma troca só, os demais releem o arquivo; trava velha é descartada; não sobra temporário', unix, async () => {
  const token = await pairedFile();
  const server = fakeServer(token);
  await writeFile(join(directory, 'device.lock'), '', { mode: 0o600 });
  await utimes(join(directory, 'device.lock'), new Date(0), new Date(0));
  await writeFile(join(directory, 'device.0123456789ab.tmp'), 'sobra', { mode: 0o600 });
  const adapters = Array.from({ length: 4 }, () => openCredential(server.send));
  for (const adapter of adapters) assert.equal((await adapter.current()).token, token);
  await Promise.all(adapters.map(adapter => adapter.rotate()));
  assert.equal(server.state.applied, 1);
  for (const adapter of adapters) assert.equal((await adapter.current()).token, server.state.current);
  assert.deepEqual(await readdir(directory), ['device.json']);
});

test('processos separados do Bridge contra o servidor real: trocam uma vez e nenhum é revogado', { ...unix, timeout: 120_000 }, async () => {
  const h = await harness();
  try {
    const { id, token } = await h.pair();
    await rm(join(directory, 'device.json'), { force: true });
    await writeDevice(h.origin, token);
    await h.due(id);
    const run = () => promisify(execFile)(process.execPath, [resolve('apps/bridge/bridge.mjs'), 'connect', '--once'], { env: process.env });
    await Promise.all([run(), run(), run(), run()]);
    const saved = JSON.parse(await readFile(join(directory, 'device.json'), 'utf8'));
    assert.notEqual(saved.token, token);
    assert.equal(saved.next, undefined);
    assert.equal((await row(h.db, id)).token_hash, hashToken(saved.token));
    await h.closeWindow();
    await run();
    assert.equal((await row(h.db, id)).revoked_at, null);
  } finally { await h.close(); }
});
