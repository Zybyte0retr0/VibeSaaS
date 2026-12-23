import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { changeMember } from '../apps/web/src/collaboration.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { expireGuests } from '../apps/web/src/guest-expiry.ts';
import { orderedMigrations, prepareMigration } from '../apps/web/src/migration-plan.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Acesso de convidado vencido (migração 1073) e prazo obrigatório ao rebaixar. Contas sintéticas, PGlite.
const passphrase = 'test-only-passphrase';

async function setup() {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const send = (method: string, path: string, fields: Record<string, string> = {}, cookie = '') => fetch(origin + path, {
    method, redirect: 'manual', body: method === 'POST' ? new URLSearchParams(fields) : undefined, signal: AbortSignal.timeout(15000),
    headers: { Origin: origin, Cookie: cookie, ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) } });
  const post = (path: string, fields: Record<string, string>, cookie = '') => send('POST', path, fields, cookie);
  const get = (path: string, cookie = '') => send('GET', path, {}, cookie);
  async function register(name: string) {
    const email = `${name.toLowerCase()}@example.test`;
    const response = await post('/register', { name, email, password: passphrase, username: name.toLowerCase() + '-dev', age: '1' });
    const cookie = response.headers.getSetCookie().map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
    const { rows: [row] } = await db.query<{ id: string; ws: string }>('SELECT a.id, w.id AS ws FROM account a JOIN workspace w ON w.owner_id=a.id WHERE a.email=$1', [email]);
    return { cookie, id: row.id, ws: row.ws, token: cookie.split('=')[1] };
  }
  async function join(owner: { cookie: string; ws: string }, who: { cookie: string }, role: string, days = '') {
    const created = await post(`/access/invites?workspace=${owner.ws}`, { role, ...(days ? { days } : {}) }, owner.cookie);
    const code = (await created.text()).match(/value="([\w-]{43})"/)?.[1] ?? '';
    assert.equal((await post('/invites/accept', { code }, who.cookie)).status, 303);
  }
  const close = async () => { server.closeAllConnections(); server.close(); await db.close(); };
  return { db, post, get, register, join, close };
}

test('o acesso acaba no instante do prazo, sem varredura; a varredura ainda enxerga a linha; o dono nunca vence', { timeout: 60000 }, async () => {
  const { db, get, register, join, close } = await setup();
  try {
    const ana = await register('Ana'); const gui = await register('Gui');
    await join(ana, gui, 'guest', '1');
    await db.query("UPDATE membership SET expires_at = clock_timestamp() + interval '2 seconds' WHERE account_id=$1", [gui.id]);
    const home = `/?workspace=${ana.ws}`;
    assert.equal((await get(home, gui.cookie)).status, 200);
    const stream = await get(`/events?workspace=${ana.ws}&channel=${(await db.query<{ id: string }>('SELECT id FROM channel WHERE workspace_id=$1 LIMIT 1', [ana.ws])).rows[0].id}`, gui.cookie);
    assert.equal(stream.status, 200);
    assert.match(await stream.text(), /event: revoked/, 'o fluxo aberto cai sozinho no vencimento');
    assert.equal((await get(home, gui.cookie)).status, 404);
    assert.equal((await db.query('SELECT 1 FROM workspace_access WHERE account_id=$1 AND workspace_id=$2', [gui.id, ana.ws])).rows.length, 0);
    assert.equal((await db.query('SELECT 1 FROM membership WHERE account_id=$1', [gui.id])).rows.length, 1);
    const data = await (await get(`/settings/privacy`, gui.cookie)).text();
    assert.ok(!data.includes(ana.ws));
    const access = await (await get(`/access?workspace=${ana.ws}`, ana.cookie)).text();
    assert.match(access, /Acesso vencido em/);
    assert.equal((await get(home, ana.cookie)).status, 200, 'o dono não tem prazo');
    assert.equal(await expireGuests(db), 1);
    assert.equal((await db.query('SELECT 1 FROM membership WHERE account_id=$1', [gui.id])).rows.length, 0);
  } finally { await close(); }
});

test('rebaixar para convidado exige prazo; convidado antigo sem prazo não muda e aparece na tela', { timeout: 60000 }, async () => {
  const { db, post, get, register, join, close } = await setup();
  try {
    const ana = await register('Ana'); const mel = await register('Mel'); const old = await register('Antigo');
    await join(ana, mel, 'member');
    await join(ana, old, 'guest');
    const role = `/access/role?workspace=${ana.ws}`;
    for (const days of [undefined, '', '0', '366', '1.5', 'x']) {
      assert.equal((await post(role, { id: mel.id, role: 'guest', ...(days === undefined ? {} : { days }) }, ana.cookie)).status, 400, String(days));
    }
    for (const days of [null, 0, 366, 1.5]) assert.equal(await changeMember(db, ana.ws, ana.id, ana.token, mel.id, 'guest', days), false);
    const read = async (id: string) => (await db.query<{ role: string; days: number | null }>(
      'SELECT role, round(extract(epoch FROM (expires_at - clock_timestamp())) / 86400)::int AS days FROM membership WHERE account_id=$1', [id])).rows[0];
    assert.deepEqual(await read(mel.id), { role: 'member', days: null });
    assert.equal((await post(role, { id: mel.id, role: 'guest', days: '14' }, ana.cookie)).status, 303);
    assert.deepEqual(await read(mel.id), { role: 'guest', days: 14 });
    assert.equal((await post(role, { id: mel.id, role: 'member', days: '14' }, ana.cookie)).status, 400, 'só convidado tem prazo');
    assert.equal((await post(role, { id: mel.id, role: 'member' }, ana.cookie)).status, 303);
    assert.deepEqual(await read(mel.id), { role: 'member', days: null });
    // Quem já era convidado sem prazo continua assim, com acesso, e a tela avisa o dono.
    assert.deepEqual(await read(old.id), { role: 'guest', days: null });
    assert.equal((await get(`/?workspace=${ana.ws}`, old.cookie)).status, 200);
    const page = await (await get(`/access?workspace=${ana.ws}`, ana.cookie)).text();
    assert.match(page, /Convidados sem validade \(o acesso não vence sozinho\): @antigo-dev\./);
    assert.match(page, /Convidado sem validade: o acesso não vence\./);
  } finally { await close(); }
});

test('corrida entre renovação e varredura: o resultado nunca é acesso sem associação nem renovação perdida pela metade', { timeout: 60000 }, async () => {
  const { db, post, get, register, join, close } = await setup();
  try {
    const ana = await register('Ana'); const gui = await register('Gui');
    for (let round = 0; round < 4; round++) {
      await db.query('DELETE FROM membership WHERE account_id=$1', [gui.id]);
      await join(ana, gui, 'guest', '1');
      await db.query("UPDATE membership SET expires_at = clock_timestamp() - interval '1 second' WHERE account_id=$1", [gui.id]);
      const renew = () => post(`/access/guest-expiry?workspace=${ana.ws}`, { id: gui.id, days: '5' }, ana.cookie);
      const [first, second] = round % 2 ? await Promise.all([renew(), expireGuests(db)]) : (await Promise.all([expireGuests(db), renew()])).reverse();
      const renewed = (first as Response).status === 303;
      assert.equal(second, renewed ? 0 : 1);
      assert.equal((await get(`/?workspace=${ana.ws}`, gui.cookie)).status, renewed ? 200 : 404);
    }
  } finally { await close(); }
});

test('migração 1073 sobre banco existente e limpo: preserva colunas, permissões, views dependentes e linhas', { timeout: 90000 }, async () => {
  const db = new PGlite({ extensions: { pg_trgm } });
  try {
    const apply = async (items: typeof orderedMigrations) => db.transaction(async tx => {
      await tx.exec(prepareMigration);
      for (const { version, sql } of items) {
        await tx.exec(sql);
        await tx.query('INSERT INTO talkbyte_migration (version) VALUES ($1)', [version]);
      }
    });
    await apply(orderedMigrations.filter(item => item.version !== 1073));
    const account = async (name: string) => (await db.query<{ id: string }>(
      "INSERT INTO account (email, name, username, password) VALUES ($1,$2,$2,'x') RETURNING id", [`${name}@example.test`, name])).rows[0].id;
    const owner = await account('dona'); const guest = await account('gui'); const endless = await account('gal'); const member = await account('mel');
    const { rows: [space] } = await db.query<{ id: string }>("INSERT INTO workspace (owner_id, name) VALUES ($1,'W') RETURNING id", [owner]);
    await db.query('INSERT INTO organization (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [space.id]);
    await db.query("INSERT INTO membership (workspace_id, account_id, role, expires_at) VALUES ($1,$2,'guest', now() - interval '1 day'), ($1,$3,'guest',NULL), ($1,$4,'member', now() - interval '1 day')",
      [space.id, guest, endless, member]);
    await db.exec('CREATE ROLE leitor_teste NOLOGIN; GRANT SELECT ON workspace_access TO leitor_teste');
    const columns = async () => (await db.query("SELECT column_name, data_type FROM information_schema.columns WHERE table_name='workspace_access' ORDER BY ordinal_position")).rows;
    const who = async () => (await db.query<{ account_id: string }>('SELECT account_id FROM workspace_access WHERE workspace_id=$1', [space.id])).rows.map(row => row.account_id).sort();
    const shape = await columns();
    assert.equal((await who()).length, 4);
    await apply(orderedMigrations.filter(item => item.version === 1073));
    assert.deepEqual(await columns(), shape);
    assert.deepEqual(await who(), [owner, endless, member].sort());
    assert.equal((await db.query('SELECT 1 FROM membership WHERE workspace_id=$1', [space.id])).rows.length, 3);
    assert.equal((await db.query<{ ok: boolean }>("SELECT has_table_privilege('leitor_teste','workspace_access','SELECT') AS ok")).rows[0].ok, true);
    await db.query('SELECT * FROM direct_access'); await db.query('SELECT * FROM direct_read_access');
  } finally { await db.close(); }
  const clean = await openDatabase();
  try {
    assert.equal((await clean.query('SELECT 1 FROM talkbyte_migration WHERE version=1073')).rows.length, 1);
  } finally { await clean.close(); }
});
