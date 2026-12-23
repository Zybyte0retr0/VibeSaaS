import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, scrypt } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { recordAgeDeclaration } from '../apps/web/src/age.ts';
import { hashToken } from '../apps/web/src/auth.ts';
import { openDatabase, type Database, type Queryable } from '../apps/web/src/database.ts';
import { orderedMigrations, prepareMigration } from '../apps/web/src/migration-plan.ts';
import { prepareSecrets } from '../apps/web/src/secrets-migration.ts';
import { serverData } from '../apps/web/src/desktop.ts';
import { expectedPhrase } from '../apps/web/src/emergency.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { insertWorkspace } from '../apps/web/src/workspaces.ts';

// Atualização de quem já usa: banco parado na versão 1072, com linhas gravadas nos formatos daquela versão, aberto pelo código atual.
// As migrações publicadas não mudam, então aplicar só até a 1072 recria o esquema antigo. Dados fictícios, gerados aqui.
const oldVersion = 1072;
// Publicadas depois da 1072 com número menor (adaptadores de IA): o banco antigo não as tinha.
const publishedLater = [1065, 1066];
const password = 'senha-ficticia-atualizacao';
const sessionToken = 's'.repeat(43);
const bridgeToken = 'b'.repeat(43);
const invite = 'c'.repeat(43);
const totpSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const recoveryCode = 'ABCDE23456';

async function oldPasswordHash() {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await promisify(scrypt)(password, salt, 64) as Buffer).toString('hex')}`;
}

async function oldDatabase(path: string, keyDir: string) {
  const db = new PGlite(path, { extensions: { pg_trgm } });
  await db.transaction(async tx => {
    await tx.exec(prepareMigration);
    for (const { version, sql } of orderedMigrations) {
      if (version > oldVersion || publishedLater.includes(version)) continue;
      await tx.exec(sql);
      await tx.query('INSERT INTO talkbyte_migration (version) VALUES ($1)', [version]);
    }
  });
  const insert = async (sql: string, params: unknown[] = []) => (await db.query<{ id: string }>(sql, params)).rows[0]?.id;
  const spaces: Record<string, string> = {};
  const account = async (name: string, username: string) => {
    const id = await insert('INSERT INTO account (name, email, password, username) VALUES ($1,$2,$3,$4) RETURNING id',
      [name, `${username}@example.test`, await oldPasswordHash(), username]);
    await recordAgeDeclaration(db as unknown as Queryable, id, 'signup');
    // Como no cadastro: toda conta nasce com o próprio workspace.
    spaces[username] = await db.transaction(tx => insertWorkspace(tx as unknown as Queryable, id, name));
    return id;
  };
  const owner = await account('Dona', 'dona-antiga');
  const support = await account('Conta Antiga', 'suporte');
  const twoFactor = await account('Duas Etapas', 'duas-etapas');
  const invited = await account('Nova', 'nova-antiga');
  const workspace = spaces['dona-antiga'];
  const channel = await insert('SELECT id FROM channel WHERE workspace_id=$1', [workspace]);
  await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member'), ($1,$3,'guest')", [workspace, support, twoFactor]);
  await db.query("INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'Fica'), ($1,$2,'Apagada depois do backup')", [channel, owner]);
  await db.query('INSERT INTO session (token_hash, account_id) VALUES ($1,$2)', [hashToken(sessionToken), owner]);
  await db.query('INSERT INTO device (workspace_id, name, token_hash) VALUES ($1,$2,$3)', [workspace, 'computador', hashToken(bridgeToken)]);
  await db.query("INSERT INTO invitation (workspace_id, creator_id, role, token_hash) VALUES ($1,$2,'member',$3)", [workspace, owner, hashToken(invite)]);
  await db.query('INSERT INTO account_totp (account_id, secret, enabled_at) VALUES ($1,$2,clock_timestamp())', [twoFactor, totpSecret]);
  const salt = 'sal-ficticio';
  await db.query('INSERT INTO account_recovery_code (account_id, salt, hash) VALUES ($1,$2,$3)',
    [twoFactor, salt, createHash('sha256').update(`${salt}:${recoveryCode}`).digest('hex')]);
  await prepareSecrets({ transaction: db.transaction.bind(db), query: db.query.bind(db), exec: db.exec.bind(db) } as unknown as Database, { keyDir });
  await db.close();
  return { owner, invited, workspace, channel };
}

async function counts(db: Database) {
  const { rows: tables } = await db.query<{ name: string }>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name <> 'talkbyte_migration'");
  const result: Record<string, number> = {};
  for (const { name } of tables) result[name] = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${name}"`)).rows[0].n;
  return result;
}
const migrations = async (db: Database) => (await db.query('SELECT version, applied_at::text AS at FROM talkbyte_migration ORDER BY version')).rows;

test('atualização desde a 1072: nada se perde e os acessos antigos continuam', { timeout: 120_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'tb-upgrade-'));
  const path = join(root, 'postgres');
  const ids = await oldDatabase(path, root);
  const raw = new PGlite(path, { extensions: { pg_trgm } });
  const before = await counts(raw as unknown as Database);
  await raw.close();

  let db = await openDatabase(path, { keyDir: root });
  try {
    const after = await counts(db);
    for (const [table, total] of Object.entries(before)) assert.equal(after[table], total, table);
    const applied = await migrations(db);
    assert.equal(applied.length, orderedMigrations.length);
    await db.close();
    db = await openDatabase(path, { keyDir: root });
    assert.deepEqual(await migrations(db), applied, 'a segunda abertura não reaplica nada');

    const server = createTalkByteServer(db, 'http://localhost:3000');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');
    const send = (url: string, fields?: Record<string, string>, headers: Record<string, string> = {}) =>
      fetch(`http://127.0.0.1:${address.port}${url}`, { method: fields ? 'POST' : 'GET', redirect: 'manual',
        body: fields && new URLSearchParams(fields), headers: { Origin: 'http://localhost:3000', ...headers } });
    const cookies = (response: Response) => response.headers.getSetCookie().map(item => item.split(';')[0]).join('; ');
    const login = (username: string) => send('/login', { email: `${username}@example.test`, password });
    try {
      const old = { Cookie: `tb_session=${sessionToken}` };
      const page = await send(`/?workspace=${ids.workspace}&channel=${ids.channel}`, undefined, old);
      assert.match(await page.text(), /Apagada depois do backup/);
      assert.equal((await send('/api/bridge/v1/heartbeat', {}, { Authorization: `Bearer ${bridgeToken}` })).status, 204);

      assert.equal((await login('dona-antiga')).status, 303);
      const { rows: [stored] } = await db.query<{ password: string }>('SELECT password FROM account WHERE id=$1', [ids.owner]);
      assert.match(stored.password, /^scrypt\$/);
      assert.equal((await login('dona-antiga')).status, 303, 'entra também com o formato regravado');

      const support = await login('suporte');
      assert.equal(support.status, 303);
      assert.equal((await send('/profile', { username: 'suporte', name: 'Novo apelido' }, { Cookie: cookies(support) })).status, 303);

      const challenge = await login('duas-etapas');
      assert.equal(challenge.headers.get('location'), '/login/code');
      const second = await send('/login/code', { mode: 'recovery', code: recoveryCode }, { Cookie: cookies(challenge) });
      assert.equal(second.status, 303, 'código de recuperação antigo');

      const invited = await login('nova-antiga');
      assert.equal((await send('/invites/accept', { code: invite }, { Cookie: cookies(invited) })).status, 303);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  } finally {
    await db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('restaurar o backup antigo com o registro externo não traz de volta o que foi apagado', { timeout: 120_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'tb-restore-'));
  const data = join(root, 'data'), path = join(data, 'postgres'), backup = join(root, 'backup'), ledger = join(root, 'ledger.jsonl');
  const script = (target: string, ...args: string[]) => spawnSync(process.execPath, ['scripts/reapply-deletions.mjs', ...args],
    { encoding: 'utf8', env: { ...process.env, TALKBYTE_DATA: target, TALKBYTE_DELETION_LEDGER_FILE: ledger, TALKBYTE_PG_SOCKET: undefined } });
  try {
    await mkdir(data);
    await oldDatabase(path, data);
    await cp(data, backup, { recursive: true });
    const db = await openDatabase(path, { keyDir: data });
    await db.query("UPDATE message SET body='.', deleted_at=clock_timestamp() WHERE body='Apagada depois do backup'");
    await db.close();
    assert.equal(script(path).status, 0);
    await rm(data, { recursive: true });
    await cp(backup, data, { recursive: true });

    const restored = script(path, '--all');
    assert.equal(restored.status, 0, restored.stderr);
    const check = await openDatabase(path, { keyDir: data });
    const { rows } = await check.query<{ body: string | null }>('SELECT body FROM message ORDER BY id');
    await check.close();
    assert.deepEqual(rows.map(row => row.body), ['Fica', '.']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('comandos de manutenção recusam um caminho sem banco, sem criar nada', { timeout: 60_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'tb-wrong-'));
  const commands = [['reapply-deletions'], ['emergency-revoke', '--all', '--confirm', expectedPhrase(undefined)], ['verify-audit-chain']];
  try {
    for (const [name, ...args] of commands) {
      const refused = spawnSync(process.execPath, [`scripts/${name}.mjs`, ...args], { encoding: 'utf8', timeout: 30_000,
        env: { ...process.env, TALKBYTE_DATA: join(root, 'outro', 'postgres'), TALKBYTE_PG_SOCKET: undefined, TALKBYTE_DELETION_LEDGER_FILE: undefined } });
      assert.equal(refused.status, 2, `${name}: ${refused.stdout}${refused.stderr}`);
      assert.match(refused.stderr, /TALKBYTE_DATA/, name);
      assert.equal(existsSync(join(root, 'outro')), false, name);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('servidor e comandos usam a mesma pasta padrão', () => {
  assert.equal(serverData({ APPDATA: 'C:\\Users\\x\\AppData\\Roaming' }, 'win32', 'C:\\Users\\x'), 'C:\\Users\\x\\AppData\\Roaming\\TalkByte\\postgres');
  assert.equal(serverData({}, 'linux', '/home/x'), '.talkbyte/postgres');
  assert.equal(serverData({ TALKBYTE_DATA: '/dados' }, 'win32', 'C:\\Users\\x'), '/dados');
});
