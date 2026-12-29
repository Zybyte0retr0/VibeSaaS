// Backup local e restauração (docs/BACKUP.md). Tudo em pastas temporárias com dados sintéticos; o nome tem espaço e acento de propósito.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { link, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path, { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { eraseDueAccount } from '../apps/web/src/account-data.ts';
import { backupIdPattern, backupOverview, backupSettings, BackupError, checkBackup, createBackup, findBackup, listBackups,
  pruneLocalBackups, renameRetry, type BackupSettings, type Manifest } from '../apps/web/src/backup.ts';
import { startBackups } from '../apps/web/src/backup-schedule.ts';
import { openDatabase, PreMigrationBackupFailed, type Database } from '../apps/web/src/database.ts';
import { parseBackupAction, restoreConfirmation, restoreSummary } from '../apps/web/src/desktop-backup.ts';
import { runBackupTask } from '../apps/web/src/desktop-host.ts';
import { startDesktop } from '../apps/web/src/desktop.ts';
import { discardImage, purgeImages, stageImage } from '../apps/web/src/feed-images.ts';
import { reapplyDeletions } from '../apps/web/src/lifecycle.ts';
import { orderedMigrations, prepareMigration } from '../apps/web/src/migration-plan.ts';
import { ProfileBusy } from '../apps/web/src/profile-lock.ts';
import { markerFile, previewRestore, restoreBackup, stagingFolder, verifyBackup } from '../apps/web/src/restore.ts';
import { verifyChain } from '../apps/web/src/audit-chain.ts';
import { keyFileName } from '../apps/web/src/secret-box.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const day = 86_400_000;
const image = { mime: 'image/png' as const, width: 1, height: 1, data: Buffer.from('imagem sintética') };

async function world(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'TalkByte cópia à '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = join(root, 'postgres');
  return { root, data, settings: backupSettings(data, {}) };
}

const open = (data: string, settings: BackupSettings) => openDatabase(data, { keyDir: dirname(data), backup: settings });
const source = (db: Database) => ({ dump: db.dump!, query: db.query.bind(db) });
const backup = (db: Database, settings: BackupSettings, reason: 'daily' | 'manual' = 'manual', now?: Date) => createBackup(settings, source(db), reason, now);

async function seed(db: Database) {
  await db.query('INSERT INTO account (id, email, name, password, username) VALUES ($1, $2, $3, $4, $5)',
    [id(1), 'ana@example.test', 'Ana Souza', 'x', 'ana_teste']);
  await db.query('INSERT INTO workspace (id, owner_id, name) VALUES ($1, $2, $3)', [id(2), id(1), 'Sintético']);
  await db.query('INSERT INTO organization (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [id(2)]);
  await db.query('INSERT INTO channel (id, workspace_id, name) VALUES ($1, $2, $3)', [id(3), id(2), 'geral']);
}
const say = async (db: Database, body: string) =>
  (await db.query<{ id: string }>('INSERT INTO message (channel_id, author_id, body) VALUES ($1, $2, $3) RETURNING id::text', [id(3), id(1), body])).rows[0].id;
const erase = (db: Database, message: string) =>
  db.query("UPDATE message SET body = '.', deleted_at = clock_timestamp(), changed_at = clock_timestamp() WHERE id = $1", [message]);
const messages = async (db: Database) =>
  (await db.query<{ id: string; body: string; gone: boolean }>('SELECT id::text, body, deleted_at IS NOT NULL AS gone FROM message ORDER BY message.id')).rows;
const count = async (db: Database, table: string) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;

async function post(db: Database) {
  const file = await stageImage(db, image);
  const { rows: [created] } = await db.query<{ id: string }>("INSERT INTO post (author_id, body, topic) VALUES ($1, 'com print', 'saas') RETURNING id::text", [id(1)]);
  await db.query('INSERT INTO post_image (id, post_id, mime, width, height, bytes) VALUES ($1, $2, $3, 1, 1, $4)', [file, created.id, image.mime, image.data.length]);
  await db.query('DELETE FROM post_image_purge WHERE id = $1', [file]);
  return file;
}

test('pasta de backups: ao lado do banco, variáveis só quando aceitas, caminhos do Windows e recusas', () => {
  const win = path.win32;
  const data = 'C:\\Users\\José da Silva\\AppData\\Roaming\\TalkByte\\postgres';
  const settings = backupSettings(data, {}, win);
  assert.equal(settings.dir, 'C:\\Users\\José da Silva\\AppData\\Roaming\\TalkByte\\backups');
  assert.equal(settings.ledger, 'C:\\Users\\José da Silva\\AppData\\Roaming\\TalkByte\\deletion-ledger.jsonl');
  assert.equal(settings.images, 'C:\\Users\\José da Silva\\AppData\\Roaming\\TalkByte\\feed-images');
  assert.equal(settings.auto, true);
  assert.equal(backupSettings(data, { TALKBYTE_BACKUP_DIR: 'D:\\Cópias do TalkByte', TALKBYTE_BACKUP: 'off' }, win).dir, 'D:\\Cópias do TalkByte');
  assert.equal(backupSettings(data, { TALKBYTE_BACKUP: 'off' }, win).auto, false);
  for (const bad of ['cópias', data, data + '\\pg_wal', data.toUpperCase() + '\\x', 'C:\\']) {
    assert.throws(() => backupSettings(data, { TALKBYTE_BACKUP_DIR: bad }, win), BackupError, bad);
  }
  assert.throws(() => backupSettings(data, { TALKBYTE_DELETION_LEDGER_FILE: settings.dir + '\\registro.jsonl' }, win), BackupError);
  assert.equal(backupSettings('/tmp/a b/postgres', {}, path.posix).dir, '/tmp/a b/backups');
});

test('criar, listar, conferir, abrir numa pasta temporária e recusar o corrompido', async t => {
  const { root, data, settings } = await world(t);
  const db = await open(data, settings);
  await seed(db);
  await say(db, 'primeira');
  const file = await post(db);
  await stageImage(db, image); // envio ainda não confirmado: fica fora
  const made = await backup(db, settings);
  await db.close();

  assert.match(made.id, backupIdPattern);
  assert.equal(made.manifest.reason, 'manual');
  assert.equal(made.manifest.schema, Math.max(...orderedMigrations.map(item => item.version)));
  assert.equal(made.manifest.size, (await stat(join(made.folder, 'data.tar.gz'))).size);
  assert.match(made.manifest.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(made.manifest.images.map(item => item.name), [file]);
  assert.equal((await stat(join(made.folder, 'feed-images', file))).ino, (await stat(join(root, 'feed-images', file))).ino, 'link físico');
  if (process.platform !== 'win32') {
    assert.equal((await stat(settings.dir)).mode & 0o777, 0o700);
    assert.equal((await stat(join(made.folder, 'data.tar.gz'))).mode & 0o777, 0o600);
  }
  // A chave do servidor nunca vai junto.
  assert(existsSync(join(root, keyFileName)));
  assert(!(await readdir(settings.dir, { recursive: true })).some(name => name.includes(keyFileName)));
  assert.deepEqual((await listBackups(settings)).map(item => item.id), [made.id]);
  await verifyBackup(settings, made.id);
  assert(!(await readdir(root)).some(name => name.includes('restore-verify')));
  await assert.rejects(findBackup(settings, '../../x'), BackupError);

  const archive = join(made.folder, 'data.tar.gz');
  const bytes = await readFile(archive);
  bytes[bytes.length >> 1] ^= 0xff;
  await writeFile(archive, bytes);
  await assert.rejects(checkBackup(made), /corrompido/);
  await assert.rejects(restoreBackup(settings, made.id), /corrompido/);
  const after = await open(data, settings);
  assert.equal((await messages(after))[0].body, 'primeira');
  await after.close();
  assert(!existsSync(markerFile(data)) && !existsSync(stagingFolder(data)));
});

test('a cópia espera a transação aberta terminar', async t => {
  const { data, settings } = await world(t);
  const db = await open(data, settings);
  t.after(() => db.close());
  await seed(db);
  const order: string[] = [];
  const writing = db.transaction(async tx => {
    await tx.query('INSERT INTO message (channel_id, author_id, body) VALUES ($1, $2, $3)', [id(3), id(1), 'um']);
    await new Promise(done => setTimeout(done, 300));
    await tx.query('INSERT INTO message (channel_id, author_id, body) VALUES ($1, $2, $3)', [id(3), id(1), 'dois']);
    order.push('commit');
  });
  await new Promise(done => setTimeout(done, 50));
  await db.dump!().then(() => order.push('dump'));
  await writing;
  assert.deepEqual(order, ['commit', 'dump']);
});

test('sem espaço, sem link físico, restos de gravação interrompida e arquivo preso por antivírus', async t => {
  const { data, settings } = await world(t);
  const db = await open(data, settings);
  t.after(() => db.close());
  await seed(db);
  const file = await post(db);
  const full = Object.assign(new Error('sem espaço'), { code: 'ENOSPC' });
  await assert.rejects(createBackup({ ...settings, hook: step => { if (step === 'write') throw full; } }, source(db), 'manual'), { code: 'ENOSPC' });
  assert.deepEqual(await listBackups(settings), []);
  assert.deepEqual((await readdir(settings.dir)).sort(), ['status.json']);
  assert.equal((await backupOverview(settings)).failed, true);

  await mkdir(join(settings.dir, '.tmp-interrompido'), { recursive: true });
  await writeFile(join(settings.dir, '.tmp-interrompido', 'data.tar.gz'), 'meio');
  const refused = (async () => { throw Object.assign(new Error('não deixa'), { code: 'EPERM' }); }) as typeof link;
  const made = await createBackup({ ...settings, io: { link: refused } }, source(db), 'manual');
  assert.equal(made.manifest.images[0].name, file);
  assert.notEqual((await stat(join(made.folder, 'feed-images', file))).ino, (await stat(join(settings.images, file))).ino, 'cópia');
  assert.deepEqual((await readdir(settings.dir)).sort(), [made.id]);
  assert.equal((await backupOverview(settings)).failed, false);

  let tries = 0;
  const locked = (times: number) => (async (from: string, to: string) => {
    if (tries++ < times) throw Object.assign(new Error('preso'), { code: tries % 2 ? 'EPERM' : 'EBUSY' });
    await rename(from, to);
  }) as typeof rename;
  await createBackup({ ...settings, io: { rename: locked(3) } }, source(db), 'manual');
  assert.equal(tries, 4);
  tries = 0;
  await assert.rejects(createBackup({ ...settings, io: { rename: locked(99) } }, source(db), 'manual'), /preso/);
  assert.equal(tries, 8);
  assert(!(await readdir(settings.dir)).some(name => name.startsWith('.tmp-')));
  await assert.rejects(renameRetry('a', 'b', (async () => { throw Object.assign(new Error('outro'), { code: 'EXDEV' }); }) as typeof rename), /outro/);
});

async function fake(settings: BackupSettings, reason: Manifest['reason'], ageDays: number, n: number, size = 10, now = Date.now()) {
  const at = new Date(now - ageDays * day);
  const name = `tb-${reason}-${at.toISOString().replace(/[-:.]/g, '')}-${n.toString(16).padStart(4, '0')}`;
  await mkdir(join(settings.dir, name), { recursive: true });
  const manifest: Manifest = { v: 1, id: name, reason, createdAt: at.toISOString(), schema: 1, versions: [1], format: 'tar.gz',
    size, sha256: '0'.repeat(64), images: [], keyIds: [] };
  await writeFile(join(settings.dir, name, 'manifest.json'), JSON.stringify(manifest));
  return name;
}

test('retenção: 35 dias, mínimo preservado, teto de quantidade e de espaço, atualização protegida por 7 dias', async t => {
  const { settings } = await world(t);
  const old = [await fake(settings, 'daily', 40, 1), await fake(settings, 'daily', 50, 2), await fake(settings, 'daily', 60, 3), await fake(settings, 'daily', 70, 4)];
  // Só há vencidos: os 3 mais recentes ficam.
  assert.deepEqual(await pruneLocalBackups(settings), [old[3]]);
  const recent = [await fake(settings, 'daily', 1, 5), await fake(settings, 'daily', 2, 6), await fake(settings, 'daily', 3, 7)];
  assert.deepEqual((await pruneLocalBackups(settings)).sort(), old.slice(0, 3).sort());
  const upgrade = await fake(settings, 'pre-migration', 6, 8);
  const older = await fake(settings, 'daily', 5, 9);
  assert.deepEqual(await pruneLocalBackups(settings, Date.now(), { count: 1 }), [older]);
  assert(existsSync(join(settings.dir, upgrade)), 'anterior à migração não some antes do prazo mínimo');
  assert.deepEqual(await pruneLocalBackups(settings, Date.now() + 2 * day, { bytes: 1 }), [upgrade]);
  assert.deepEqual((await listBackups(settings)).map(item => item.id).sort(), [...recent].sort());
  // Pasta estranha e link não são tocados.
  await mkdir(join(settings.dir, 'minhas fotos'));
  if (process.platform !== 'win32') await symlink(settings.root, join(settings.dir, 'tb-daily-20000101T000000000Z-0001'));
  await pruneLocalBackups(settings, Date.now() + 400 * day, { count: 1, bytes: 1 });
  assert((await readdir(settings.dir)).includes('minhas fotos'));
  assert.equal((await listBackups(settings)).length, 3);
});

// Banco como uma versão anterior o deixou: só as migrações até a penúltima.
async function oldDatabase(data: string) {
  const db = new PGlite(data, { extensions: { pg_trgm } });
  await db.exec(prepareMigration);
  for (const { version, sql } of orderedMigrations.slice(0, -1)) {
    await db.exec(sql);
    await db.query('INSERT INTO talkbyte_migration (version) VALUES ($1)', [version]);
  }
  await db.query("INSERT INTO account (id, email, name, password, username) VALUES ($1, 'velho@example.test', 'Conta Antiga', 'x', 'antiga_1')", [id(9)]);
  await db.close();
}

test('atualização: cópia da versão antiga antes de migrar; sem cópia, não migra', async t => {
  const { data, settings } = await world(t);
  await oldDatabase(data);
  const full = () => { throw Object.assign(new Error('sem espaço'), { code: 'ENOSPC' }); };
  await assert.rejects(openDatabase(data, { keyDir: dirname(data), backup: { ...settings, hook: full } }),
    error => error instanceof PreMigrationBackupFailed && /Nada foi alterado/.test(error.message));
  const last = orderedMigrations.at(-1)!.version;
  const untouched = new PGlite(data, { extensions: { pg_trgm } });
  assert.equal((await untouched.query('SELECT 1 FROM talkbyte_migration WHERE version = $1', [last])).rows.length, 0);
  await untouched.close();

  let warned = false;
  // Sem opção explícita: servidor e comandos (keyDir ao lado) fazem a cópia sozinhos.
  const db = await openDatabase(data, { keyDir: dirname(data), onPreMigrationBackup: () => { warned = true; } });
  assert(warned);
  assert.equal((await db.query('SELECT 1 FROM talkbyte_migration WHERE version = $1', [last])).rows.length, 1);
  await db.close();
  const [made] = await listBackups(settings);
  assert.equal(made.manifest.reason, 'pre-migration');
  assert(!made.manifest.versions.includes(last));
  // Reabrir sem pendência não cria outra; banco novo também não.
  await (await openDatabase(data, { keyDir: dirname(data) })).close();
  assert.equal((await listBackups(settings)).length, 1);
  const fresh = await world(t);
  await (await openDatabase(fresh.data, { keyDir: fresh.root })).close();
  assert.deepEqual(await listBackups(fresh.settings), []);
});

test('restaurar: exclusões não voltam, ids não se repetem (duas vezes e --all), acessos revogados, banco atual guardado', async t => {
  const { root, data, settings } = await world(t);
  let db = await open(data, settings);
  await seed(db);
  const kept = await say(db, 'fica');
  const doomed = await say(db, 'segredo apagado depois');
  const file = await post(db);
  await db.query("INSERT INTO session (token_hash, account_id) VALUES ('sessao', $1)", [id(1)]);
  await db.query("INSERT INTO device (id, workspace_id, name, token_hash) VALUES ($1, $2, 'pc', 'token')", [id(4), id(2)]);
  await db.query("INSERT INTO invitation (workspace_id, creator_id, token_hash, role) VALUES ($1, $2, 'convite', 'member')", [id(2), id(1)]);
  await db.query(`INSERT INTO account_passkey (account_id, credential_id, public_key, alg, label) VALUES ($1, $2, $3, -7, 'chave')`,
    [id(1), 'c'.repeat(30), 'p'.repeat(60)]);
  // Conta excluída depois do backup: a anonimização é refeita na restauração.
  await db.query("INSERT INTO account (id, email, name, password, username) VALUES ($1, 'bia@example.test', 'Bia Lima', 'x', 'bia_teste')", [id(5)]);
  const first = await backup(db, settings);
  await erase(db, doomed);
  assert.equal((await eraseDueAccount(db, id(5), false, true)).ok, true);
  const after = await say(db, 'escrita depois do primeiro backup');
  await db.close();

  const plan = await previewRestore(settings, first.id);
  assert.equal(plan.keyWarning, false);
  const done = await restoreBackup(settings, first.id);
  assert.equal(done.previousReadable, true);
  assert.deepEqual([done.missingImages, done.resurrectedAccounts, done.keyWarning], [0, 0, false]);
  assert(!existsSync(markerFile(data)) && !existsSync(stagingFolder(data)));
  // O banco anterior está guardado inteiro, na mesma retenção.
  const previous = await findBackup(settings, done.previous!);
  assert.equal(previous.manifest.reason, 'before-restore');
  await checkBackup(previous);

  db = await open(data, settings);
  assert.deepEqual((await messages(db)).map(row => [row.id, row.gone]), [[kept, false], [doomed, true]]);
  assert.equal((await messages(db))[1].body, '.');
  assert.equal((await db.query('SELECT 1 FROM account WHERE id = $1 AND removed_at IS NULL', [id(5)])).rows.length, 0);
  assert.equal((await db.query("SELECT 1 FROM account WHERE email = 'bia@example.test'")).rows.length, 0);
  for (const table of ['session', 'account_passkey', 'account_trusted_device', 'device_pairing']) assert.equal(await count(db, table), 0, table);
  assert.equal((await db.query('SELECT 1 FROM device WHERE revoked_at IS NULL')).rows.length, 0);
  assert.equal((await db.query('SELECT 1 FROM invitation WHERE revoked_at IS NULL AND used_at IS NULL')).rows.length, 0);
  assert.equal((await db.query("SELECT 1 FROM audit_event WHERE action = 'backup.restore'")).rows.length, 1);
  assert.equal((await verifyChain(db)).ok, true);
  assert(existsSync(join(root, 'feed-images', file)));
  const fresh = await say(db, 'nova, depois de restaurar');
  assert(BigInt(fresh) > BigInt(after), `id ${fresh} reutilizado`);
  const fresher = await say(db, 'apagada antes da segunda restauração');
  const second = await backup(db, settings);
  await erase(db, fresher);
  await db.close();

  // Voltar ao backup mais antigo e depois ao segundo: nada apagado volta e nada novo é apagado por uma exclusão antiga.
  await restoreBackup(settings, first.id);
  db = await open(data, settings);
  const newest = await say(db, 'escrita depois de voltar ao primeiro');
  assert(BigInt(newest) > BigInt(fresher));
  const third = await backup(db, settings);
  await db.close();
  await restoreBackup(settings, second.id);
  db = await open(data, settings);
  assert.equal((await messages(db)).find(row => row.id === fresher)!.gone, true);
  assert.equal((await messages(db)).find(row => row.id === doomed)!.gone, true);
  await db.close();
  await restoreBackup(settings, third.id);
  db = await open(data, settings);
  await reapplyDeletions(db, { all: true });
  const final = (await messages(db)).find(row => row.id === newest)!;
  assert.deepEqual([final.gone, final.body], [false, 'escrita depois de voltar ao primeiro']);
  await db.close();

  // A cópia "antes da restauração" também se restaura.
  await restoreBackup(settings, done.previous!);
  db = await open(data, settings);
  assert((await messages(db)).some(row => row.id === after));
  await db.close();
});

test('banco atual corrompido ou ausente: restaura, guarda o que havia e dá folga nas sequências', async t => {
  const { data, settings } = await world(t);
  let db = await open(data, settings);
  await seed(db);
  const last = await say(db, 'antes');
  const made = await backup(db, settings);
  await db.close();
  await writeFile(join(data, 'global', 'pg_control'), 'lixo');
  const done = await restoreBackup(settings, made.id);
  assert.equal(done.previousReadable, false);
  assert.equal((await readFile(join(`${data}.${done.previous}`, 'postgres', 'global', 'pg_control'), 'utf8')), 'lixo');
  db = await open(data, settings);
  assert(BigInt(await say(db, 'depois')) > BigInt(last) + 999_999n);
  await db.close();
  await rm(data, { recursive: true, force: true });
  const again = await restoreBackup(settings, made.id);
  assert.equal(again.previous, undefined);
  db = await open(data, settings);
  assert.equal(await count(db, 'message'), 1);
  await db.close();
});

test('imagens: o que é apagado sai também dos backups; o print que faltar não quebra a restauração', async t => {
  const { root, data, settings } = await world(t);
  let db = await open(data, settings);
  await seed(db);
  const kept = await post(db);
  const gone = await post(db);
  const made = await backup(db, settings);
  await db.query('DELETE FROM post_image WHERE id = $1', [gone]);
  await purgeImages(db);
  await discardImage(db, kept.replace(/.$/, kept.endsWith('0') ? '1' : '0'));
  assert(!existsSync(join(made.folder, 'feed-images', gone)) && !existsSync(join(root, 'feed-images', gone)));
  assert(existsSync(join(made.folder, 'feed-images', kept)));
  await db.close();
  assert.equal((await checkBackup(made)).missingImages, 1);
  const done = await restoreBackup(settings, made.id);
  assert.equal(done.missingImages, 1);
  db = await open(data, settings);
  assert.deepEqual((await db.query<{ id: string }>('SELECT id::text AS id FROM post_image')).rows.map(row => row.id), [kept]);
  assert.deepEqual(await readdir(join(root, 'feed-images')), [kept]);
  await db.close();
  // A cópia guardada também perde a imagem apagada depois.
  db = await open(data, settings);
  await db.query('DELETE FROM post_image WHERE id = $1', [kept]);
  await purgeImages(db);
  await db.close();
  assert(!existsSync(join(`${data}.${done.previous}`, 'feed-images', kept)));
});

test('chave do servidor trocada: avisa antes e depois, sem mexer nos segredos', async t => {
  const { root, data, settings } = await world(t);
  let db = await open(data, settings);
  await seed(db);
  const sealed = db.secrets!.seal('JBSWY3DPEHPK3PXP', `totp:${id(1)}`);
  await db.query('INSERT INTO account_totp (account_id, secret) VALUES ($1, $2)', [id(1), sealed]);
  const made = await backup(db, settings);
  await db.close();
  assert.equal(made.manifest.keyIds.length, 1);
  await writeFile(join(root, keyFileName), Buffer.alloc(32, 7).toString('base64') + '\n');
  t.mock.method(console, 'warn', () => {});
  assert.equal((await previewRestore(settings, made.id)).keyWarning, true);
  const done = await restoreBackup(settings, made.id);
  assert.equal(done.keyWarning, true);
  db = await open(data, settings);
  assert.equal((await db.query<{ secret: string }>('SELECT secret FROM account_totp')).rows[0].secret, sealed);
  await db.close();
});

test('queda em cada passo: sempre sobra um banco inteiro e a próxima abertura termina', { timeout: 300_000 }, async t => {
  class Crash extends Error {}
  const steps = ['ledger', 'extracted', 'prepared', 'before-marker', 'marker', 'moved-data', 'moved-images', 'installed-data', 'installed-images', 'checking'];
  const committed = steps.indexOf('marker');
  const { data, settings } = await world(t);
  let db = await open(data, settings);
  await seed(db);
  await say(db, 'do backup');
  await post(db);
  const made = await backup(db, settings);
  await db.close();
  for (const [index, step] of steps.entries()) {
    db = await open(data, settings);
    const marker = `antes da queda em ${step}`;
    await say(db, marker);
    await db.close();
    await assert.rejects(restoreBackup({ ...settings, hook: at => { if (at === step) throw new Crash(); } }, made.id),
      error => error instanceof Crash || (error as Error).cause instanceof Crash, step);
    // Uma queda de verdade durante o preparo deixaria a pasta: a abertura a limpa.
    if (index < committed) await mkdir(join(stagingFolder(data), 'postgres'), { recursive: true });
    db = await open(data, settings);
    const bodies = (await messages(db)).map(row => row.body);
    assert(bodies.includes('do backup'), step);
    assert.equal(bodies.includes(marker), index < committed, step);
    assert.equal(await count(db, 'post_image'), 1, step);
    await db.close();
    assert(!existsSync(markerFile(data)) && !existsSync(stagingFolder(data)), step);
    assert.equal((await readdir(join(dirname(data), 'feed-images'))).length, 1, step);
  }
});

test('o banco restaurado não abre de verdade: volta ao anterior, mesmo com queda no meio da volta', { timeout: 300_000 }, async t => {
  class Crash extends Error {}
  const { data, settings } = await world(t);
  let db = await open(data, settings);
  await seed(db);
  await say(db, 'do backup');
  await post(db);
  const made = await backup(db, settings);
  await say(db, 'só no atual');
  await db.close();
  for (const crash of [undefined, 'rollback-moved', 'rollback-data']) {
    await assert.rejects(restoreBackup({ ...settings, hook: at => {
      if (at === 'open-check') throw new Error('não abriu');
      if (at === crash) throw new Crash();
    } }, made.id), crash ? Crash : /banco anterior voltou/);
    db = await open(data, settings);
    assert((await messages(db)).some(row => row.body === 'só no atual'), String(crash));
    assert.equal(await count(db, 'session'), 0);
    await db.close();
    assert(!existsSync(markerFile(data)) && !existsSync(stagingFolder(data)), String(crash));
    assert.equal((await readdir(join(dirname(data), 'feed-images'))).length, 1);
  }
});

test('arquivo preso: a troca desiste sem mexer em nada; com o servidor aberto a restauração recusa', async t => {
  const { data, settings } = await world(t);
  const db = await open(data, settings);
  await seed(db);
  await say(db, 'atual');
  const made = await backup(db, settings);
  if (['linux', 'win32'].includes(process.platform)) await assert.rejects(restoreBackup(settings, made.id), ProfileBusy);
  await db.close();
  const stuck = (async (from: string, to: string) => {
    if (from === data) throw Object.assign(new Error('preso'), { code: 'EBUSY' });
    await rename(from, to);
  }) as typeof rename;
  await assert.rejects(restoreBackup({ ...settings, io: { rename: stuck } }, made.id), /preso/);
  assert(!existsSync(markerFile(data)));
  const after = await open(data, settings);
  assert.equal((await messages(after))[0].body, 'atual');
  await after.close();
});

test('agendador: um por dia, registro de exclusões em dia e nada quando desligado', async t => {
  const { data, settings } = await world(t);
  const db = await open(data, settings);
  t.after(() => db.close());
  await seed(db);
  let now = Date.now();
  const schedule = startBackups(db, settings, { delayMs: 3_600_000, now: () => now });
  await schedule.tick();
  await schedule.tick();
  assert.equal((await listBackups(settings)).length, 1);
  assert.equal(await readFile(settings.ledger, 'utf8'), '');
  const message = await say(db, 'apagar');
  await erase(db, message);
  await schedule.tick();
  assert.match(await readFile(settings.ledger, 'utf8'), new RegExp(`"channel_message","ref":"${message}"`));
  now += day + 1;
  await schedule.tick();
  assert.equal((await listBackups(settings)).length, 2);
  await schedule.stop();
  const off = startBackups(db, { ...settings, auto: false }, { delayMs: 3_600_000, now: () => now + 2 * day });
  await off.tick();
  assert.equal((await listBackups(settings)).length, 2);
  await off.create();
  assert.equal((await listBackups(settings)).length, 3);
  await off.stop();
});

test('app instalado: restaurar e entrar com a senha; sessão antiga não vale', { timeout: 180_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'TalkByte instalação é '));
  let app = await startDesktop(root);
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  const request = (route: string, cookie = '', fields?: Record<string, string>) => fetch(app.origin + route, {
    method: fields ? 'POST' : 'GET', body: fields && new URLSearchParams(fields), redirect: 'manual',
    headers: { 'X-TalkByte-Desktop': app.key, Origin: app.origin, Cookie: cookie }, signal: AbortSignal.timeout(30_000)
  });
  const credentials = { name: 'Dona', email: 'dona@desktop.test', age: '1', password: 'synthetic-only' };
  const registered = await request('/register', '', credentials);
  const cookie = registered.headers.get('set-cookie')!.split(';')[0];
  const settingsPage = await (await request('/settings', cookie)).text();
  assert.match(settingsPage, /Backups deste computador/);
  assert.equal((await request('/desktop-backup.js')).status, 200);
  await app.backups.create();
  const overview = await app.backups.overview();
  assert.equal(overview.backups.length, 1);
  assert(!JSON.stringify(overview).includes(root), 'a página não recebe caminho');
  await app.close();
  const settings = backupSettings(join(root, 'TalkByte', 'postgres'), {});
  await restoreBackup(settings, overview.backups[0].id);
  // No diálogo de falha, o banco guardado antes da restauração (mais novo) não é oferecido.
  assert.equal((await listBackups(settings))[0].manifest.reason, 'before-restore');
  assert.equal((await runBackupTask<{ id: string }>(root, 'latest')).id, overview.backups[0].id);
  app = await startDesktop(root);
  const old = await request('/settings', cookie);
  assert.notEqual(old.status, 200, old.headers.get('location') ?? '');
  assert.equal((await request('/login', '', credentials)).status, 303);
});

test('ponte do app: formato fechado, sem caminho; textos da confirmação', () => {
  const backupId = 'tb-daily-20261228T101500123Z-0a1b';
  assert.deepEqual(parseBackupAction({ action: 'status' }), { action: 'status' });
  assert.deepEqual(parseBackupAction({ action: 'restore', value: backupId }), { action: 'restore', value: backupId });
  assert.deepEqual(parseBackupAction({ action: 'restore', value: 'antes-20261228T101500123Z-0a1b' }), { action: 'restore', value: 'antes-20261228T101500123Z-0a1b' });
  for (const bad of [null, [], {}, { action: 'restore' }, { action: 'restore', value: '../x' }, { action: 'restore', value: 'C:\\x' },
    { action: 'restore', value: backupId + '/..' }, { action: 'open', value: 'C:\\' }, { action: 'create', dir: '/tmp' }, { action: 'delete' }]) {
    assert.equal(parseBackupAction(bad), undefined, JSON.stringify(bad));
  }
  const asked = restoreConfirmation('2026-12-28T10:15:00.000Z', true);
  assert.match(asked.intro, /volta a ter acesso/);
  assert.match(asked.intro, /chave deste computador não abre/);
  assert.doesNotMatch(restoreSummary({ keyWarning: false, missingImages: 0, resurrectedAccounts: 0, previousReadable: true }), /indisponível/);
});

test('linha de comando: listar, criar, conferir, simular, confirmar; recusa PostgreSQL e caminho errado', { timeout: 300_000 }, async t => {
  const { data, settings } = await world(t);
  const db = await open(data, settings);
  await seed(db);
  await db.close();
  const run = async (args: string[], env: Record<string, string> = {}) => {
    try {
      const { stdout } = await promisify(execFile)(process.execPath, [resolve('scripts/backup.mjs'), ...args],
        { env: { PATH: process.env.PATH, TALKBYTE_DATA: data, ...env } });
      return { code: 0, out: stdout };
    } catch (error) {
      const failed = error as { code: number; stderr: string };
      return { code: failed.code, out: failed.stderr };
    }
  };
  assert.match((await run(['create'])).out, /Backup criado/);
  const [made] = await listBackups(settings);
  assert.match((await run(['list'])).out, new RegExp(made.id));
  assert.match((await run(['verify', made.id])).out, /Íntegro/);
  const before = await readdir(dirname(data));
  assert.match((await run(['restore', made.id])).out, /SIMULAÇÃO/);
  assert.deepEqual((await readdir(dirname(data))).sort(), before.sort());
  assert.equal((await run(['restore', made.id, '--confirm', 'sim'])).code, 2);
  assert.match((await run(['restore', made.id, '--confirm', `RESTAURAR ${made.id}`])).out, /Restauração concluída/);
  assert.match((await run(['list'], { TALKBYTE_PG_SOCKET: '/var/run/x' })).out, /pg_dump/);
  const wrong = join(dirname(data), 'errado', 'postgres');
  assert.equal((await run(['list'], { TALKBYTE_DATA: wrong })).code, 2);
  assert(!existsSync(wrong));
});
