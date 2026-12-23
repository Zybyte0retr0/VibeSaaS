import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createSession, hashPassword } from '../apps/web/src/auth.ts';
import { newPairing, revokeDevices } from '../apps/web/src/bridge.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// App de computador e Bridge de terminal no mesmo computador: cada um tem a própria pasta e o próprio dispositivo. Dados sintéticos.
const root = await mkdtemp(join(tmpdir(), 'talkbyte-coexist-'));
const appHome = join(root, 'app');
const terminalHome = join(root, 'terminal');
process.env.TALKBYTE_BRIDGE_DIR = appHome;
after(() => rm(root, { recursive: true, force: true }));
const { createAppAgent } = await import(pathToFileURL(resolve('apps/bridge/app-agent.mjs')).href);

async function until(ready: () => boolean | Promise<boolean>, what: string) {
  for (let index = 0; index < 400 && !await ready(); index++) await wait(25);
  assert(await ready(), 'não convergiu: ' + what);
}

test('troca de credencial e revogação de um não desconectam o outro, e nada vai para o log', { timeout: 90_000, skip: process.platform === 'win32' }, async t => {
  const logged: string[] = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    t.mock.method(console, method, (...values: unknown[]) => { logged.push(values.map(String).join(' ')); });
  }
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const { rows: [owner] } = await db.query<{ id: string }>(
    "INSERT INTO account (email, name, password, username) VALUES ('c@example.test','C',$1,'c-dev') RETURNING id", [await hashPassword('test-only-passphrase')]);
  const { rows: [space] } = await db.query<{ id: string }>("INSERT INTO workspace (owner_id, name) VALUES ($1,'W') RETURNING id", [owner.id]);
  await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [space.id]);
  const code = async () => {
    const value = await newPairing(db, space.id, owner.id, await createSession(db, owner.id), { password: 'test-only-passphrase' });
    assert(value && value !== 'limit');
    return value.code;
  };

  async function terminal(args: string[], input?: string) {
    const child = spawn(process.execPath, [resolve('apps/bridge/bridge.mjs'), ...args], { env: { ...process.env, TALKBYTE_BRIDGE_DIR: terminalHome } });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    // O código só pode ser escrito depois da pergunta.
    if (input) child.stderr.once('data', () => child.stdin.end(input + '\n'));
    const [status] = await once(child, 'exit');
    logged.push(output);
    return { status, output };
  }

  const statuses: string[] = [];
  const results: (string | undefined)[] = [];
  const agent = createAppAgent({ pause: 50, adapter: { detect: async () => ({ available: true }), models: async () => ['falso:latest'] },
    send: (message: { type: string; status?: { state: string }; error?: string }) => {
      if (message.type === 'status') statuses.push(message.status!.state);
      if (message.type === 'result') results.push(message.error);
    } });
  t.after(async () => {
    await agent.receive({ type: 'stop' });
    server.close();
    server.closeAllConnections();
    await db.close();
  });
  const configure = (enabled: boolean) => agent.receive({ type: 'configure', origin, key: 'sem-uso', model: 'falso:latest', enabled });
  const stored = async (home: string) => (JSON.parse(await readFile(join(home, 'device.json'), 'utf8')) as { token: string }).token;
  const devices = async () => (await db.query<{ id: string; name: string; revoked_at: Date | null; rotated: boolean }>(
    `SELECT id::text, name, revoked_at, EXISTS (SELECT 1 FROM device_retired_token k WHERE k.device_id = device.id) AS rotated FROM device ORDER BY name`)).rows;
  const beats = () => terminal(['connect', '--once']);

  await configure(false);
  await agent.receive({ type: 'pair', id: 1, code: await code(), name: 'App' });
  assert.deepEqual(results, [undefined]);
  assert.equal((await terminal(['pair', origin, 'Terminal'], await code())).status, 0);
  const first = [await stored(appHome), await stored(terminalHome)];
  assert.notEqual(first[0], first[1]);

  // As duas credenciais vencem. Cada processo troca só a própria.
  await db.query("UPDATE device SET token_issued_at = clock_timestamp() - interval '8 days'");
  assert.equal((await beats()).status, 0);
  assert.equal(await stored(appHome), first[0]);
  await configure(true);
  await until(async () => await stored(appHome) !== first[0], 'troca do app');
  assert.notEqual(await stored(terminalHome), first[1]);
  // Fora da janela de sobreposição, um token antigo reapresentado revogaria o dispositivo: ninguém o reapresenta.
  await db.query("UPDATE device_retired_token SET accept_until = clock_timestamp() - interval '1 second'");
  await configure(true);
  assert.equal((await beats()).status, 0);
  await until(() => statuses.at(-1) === 'ready', 'app pronto');
  await wait(1200);
  assert.deepEqual((await devices()).map(item => [item.name, item.revoked_at, item.rotated]), [['App', null, true], ['Terminal', null, true]]);
  assert(!statuses.includes('revoked'));
  const second = [await stored(appHome), await stored(terminalHome)];

  // Revogar o app: ele avisa; o terminal continua.
  await revokeDevices(db, space.id, owner.id, (await devices())[0].id);
  await until(() => statuses.at(-1) === 'revoked', 'aviso no app');
  assert.equal((await beats()).status, 0);

  // Ligar o app de novo e revogar o terminal: o terminal avisa; o app continua.
  await agent.receive({ type: 'pair', id: 2, code: await code(), name: 'App de novo' });
  await until(() => statuses.at(-1) === 'ready', 'app religado');
  await revokeDevices(db, space.id, owner.id, (await devices()).find(item => item.name === 'Terminal')!.id);
  const refused = await beats();
  assert.equal(refused.status, 1);
  assert.match(refused.output, /revogado ou credencial inválida/);
  await wait(1200);
  assert.equal(statuses.at(-1), 'ready');

  const everything = logged.join('\n');
  for (const secret of [...first, ...second, await stored(appHome), 'test-only-passphrase']) {
    assert(!everything.includes(secret), 'credencial no log');
  }
});
