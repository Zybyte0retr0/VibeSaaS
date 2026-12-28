// Restauração segura (docs/BACKUP.md). O banco novo é preparado inteiro numa pasta à parte (conferido, aberto, migrado, com exclusões,
// sequências e credenciais tratadas) e só então troca de lugar com o atual, que é renomeado e guardado, nunca apagado. A troca é feita com
// renames sob um marcador: queda em qualquer passo é retomada na próxima abertura e sempre sobra um banco inteiro.
import { randomBytes } from 'node:crypto';
import { cp, lstat, mkdir, readdir, readFile, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { recordAuditStrict } from './audit.ts';
import {
  BackupError, backupIdPattern, checkBackup, describe, findBackup, hashTree, linkOrCopy, newStamp, previousFolder, pruneLocalBackups, removeTree,
  renameRetry, replaceFile, sha256File, syncDirectory, type BackupEntry, type BackupSettings, type FileRecord, type Manifest
} from './backup.ts';
import { openDatabase, type Queryable } from './database.ts';
import { exportLedger, parseLedger, syncLedgerFile, type LedgerEntry } from './lifecycle.ts';
import { orderedMigrations } from './migration-plan.ts';
import { reserveProfile } from './profile-lock.ts';
import { revokeCredentials } from './revocation.ts';
import { loadSecretBox } from './secret-box.ts';

/** Folga das sequências quando o banco anterior não abre e não dá para saber até onde ele chegou. */
export const unknownSequenceMargin = 1_000_000n;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const markerFile = (data: string) => `${data}.restore.json`;
export const stagingFolder = (data: string) => `${data}.restore-new`;

type Marker = { v: 1; phase: 'swap' | 'check' | 'rollback'; previous: string; hadData: boolean; hadImages: boolean };

const isDirectory = async (folder: string) => (await lstat(folder).catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return undefined;
  throw error;
}))?.isDirectory() ?? false;
const isFile = async (file: string) => (await lstat(file).catch(() => undefined))?.isFile() ?? false;
const hasContent = async (folder: string) => await isDirectory(folder) && (await readdir(folder)).length > 0;

const move = (settings: BackupSettings, from: string, to: string) => renameRetry(from, to, settings.io?.rename);

async function readMarker(data: string): Promise<Marker | undefined> {
  const text = await readFile(markerFile(data), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (text === undefined) return undefined;
  let value: Marker;
  try { value = JSON.parse(text) as Marker; } catch { value = undefined as unknown as Marker; }
  if (value?.v !== 1 || !['swap', 'check', 'rollback'].includes(value.phase) || !backupIdPattern.test(value.previous ?? '')
    || typeof value.hadData !== 'boolean' || typeof value.hadImages !== 'boolean') {
    throw new BackupError('O marcador de restauração está ilegível. Não apague nada: veja docs/BACKUP.md.');
  }
  return value;
}

const writeMarker = (settings: BackupSettings, marker: Marker) =>
  replaceFile(markerFile(settings.data), JSON.stringify(marker), settings.io?.rename);

async function removeMarker(settings: BackupSettings) {
  await rm(markerFile(settings.data), { force: true });
  await syncDirectory(settings.root);
}

/** Banco vazio, criado agora só para reservar o nome, sai da frente do rename (o Windows não renomeia por cima). */
async function removeIfEmpty(folder: string) {
  if (await isDirectory(folder) && !(await readdir(folder)).length) await rmdir(folder);
}

// Cada passo confere o que já foi feito, então repetir depois de uma queda continua de onde parou. Ordem: tira o banco antigo,
// tira as imagens antigas, instala o banco novo, instala as imagens novas.
async function swap(settings: BackupSettings, marker: Marker) {
  const previous = previousFolder(settings, marker.previous);
  const staging = stagingFolder(settings.data);
  const newData = path.join(staging, 'postgres');
  const newImages = path.join(staging, 'feed-images');
  if (marker.hadData && await isDirectory(newData) && !await isDirectory(path.join(previous, 'postgres'))) {
    await move(settings, settings.data, path.join(previous, 'postgres'));
  }
  await settings.hook?.('moved-data');
  if (marker.hadImages && await isDirectory(newImages) && !await isDirectory(path.join(previous, 'feed-images'))) {
    await move(settings, settings.images, path.join(previous, 'feed-images'));
  }
  await settings.hook?.('moved-images');
  if (await isDirectory(newData)) {
    await removeIfEmpty(settings.data);
    await move(settings, newData, settings.data);
  }
  await settings.hook?.('installed-data');
  if (await isDirectory(newImages)) {
    await removeIfEmpty(settings.images);
    await move(settings, newImages, settings.images);
  }
  await syncDirectory(settings.root);
  await settings.hook?.('installed-images');
}

async function rollback(settings: BackupSettings, marker: Marker) {
  const previous = previousFolder(settings, marker.previous);
  const staging = stagingFolder(settings.data);
  await mkdir(staging, { recursive: true, mode: 0o700 });
  const aside = async (from: string, name: string) => {
    if (!await isDirectory(from)) return;
    await removeTree(path.join(staging, name));
    await move(settings, from, path.join(staging, name));
  };
  const oldData = path.join(previous, 'postgres');
  const oldImages = path.join(previous, 'feed-images');
  if (await isDirectory(oldData)) {
    await aside(settings.data, 'failed-postgres');
    await settings.hook?.('rollback-moved');
    await move(settings, oldData, settings.data);
  }
  await settings.hook?.('rollback-data');
  if (await isDirectory(oldImages)) {
    await aside(settings.images, 'failed-images');
    await move(settings, oldImages, settings.images);
  } else if (!marker.hadImages) await aside(settings.images, 'failed-images');
  await removeMarker(settings);
  await removeTree(previous);
  await removeTree(staging);
}

/** Abre o banco instalado de verdade; se não abrir, volta ao anterior. true = o restaurado ficou. */
async function confirmRestored(settings: BackupSettings, marker: Marker) {
  await settings.hook?.('checking');
  try {
    await settings.hook?.('open-check');
    const db = await openDatabase(settings.data, { keyDir: settings.root, holdsLock: true, backup: false });
    await db.close();
  } catch {
    // Sem banco anterior não há para onde voltar: fica o restaurado e a falha aparece na abertura.
    if (!marker.hadData) { await removeMarker(settings); return false; }
    await writeMarker(settings, { ...marker, phase: 'rollback' });
    await rollback(settings, marker);
    return false;
  }
  await removeMarker(settings);
  await removeTree(stagingFolder(settings.data));
  return true;
}

/** Na abertura, com a trava do perfil já tomada: termina uma restauração interrompida e limpa os restos. */
export async function resumeRestore(settings: BackupSettings) {
  const marker = await readMarker(settings.data);
  if (marker) {
    if (marker.phase === 'rollback') return rollback(settings, marker);
    if (marker.phase === 'swap') {
      await swap(settings, marker);
      await writeMarker(settings, { ...marker, phase: 'check' });
    }
    await confirmRestored(settings, { ...marker, phase: 'check' });
    return;
  }
  await removeTree(stagingFolder(settings.data));
  const prefix = path.basename(settings.data) + '.antes-';
  for (const name of await readdir(settings.root).catch(() => [] as string[])) {
    // Pasta de "antes da restauração" que nunca recebeu o banco: a troca não começou.
    const folder = path.join(settings.root, name);
    if (name.startsWith(prefix) && !await isDirectory(path.join(folder, 'postgres')) && !await isDirectory(path.join(folder, 'feed-images'))) await removeTree(folder);
  }
}

async function extract(entry: BackupEntry, into: string) {
  if (entry.manifest.format === 'folder') {
    await cp(path.join(entry.folder, 'postgres'), into, { recursive: true });
    return;
  }
  const data = new Blob([await readFile(path.join(entry.folder, 'data.tar.gz'))], { type: 'application/gzip' });
  const db = new PGlite(into, { loadDataDir: data, extensions: { pg_trgm } });
  try { await db.query('SELECT 1'); } finally { await db.close(); }
}

function assertKnownSchema(entry: BackupEntry) {
  const known = new Set(orderedMigrations.map(item => item.version));
  if (entry.manifest.versions.some(version => !known.has(version))) {
    throw new BackupError('Este backup é de uma versão mais nova do TalkByte. Atualize o aplicativo antes de restaurar.');
  }
}

/** A chave atual abre os segredos deste backup? Só compara identificadores; nada é decifrado. */
async function keyMismatch(settings: BackupSettings, entry: BackupEntry) {
  if (!entry.manifest.keyIds.length) return false;
  try {
    const box = await loadSecretBox(settings.root, process.env, false);
    return !entry.manifest.keyIds.every(id => box.knows(id));
  } catch { return true; }
}

async function usable(settings: BackupSettings, id: string) {
  const entry = await findBackup(settings, id);
  assertKnownSchema(entry);
  const { missingImages } = await checkBackup(entry);
  return { entry, missingImages };
}

/** Sem alterar nada: o que seria restaurado. */
export async function previewRestore(settings: BackupSettings, id: string) {
  const { entry, missingImages } = await usable(settings, id);
  return { entry, missingImages, keyWarning: await keyMismatch(settings, entry) };
}

/** Confere o hash e abre (com as migrações) numa pasta temporária. O banco em uso não é tocado. Um de cada vez (o comando toma a trava). */
export async function verifyBackup(settings: BackupSettings, id: string) {
  const { entry, missingImages } = await usable(settings, id);
  const leftover = path.basename(settings.data) + '.restore-verify-';
  for (const name of await readdir(settings.root)) if (name.startsWith(leftover)) await removeTree(path.join(settings.root, name));
  const temporary = `${settings.data}.restore-verify-${randomBytes(4).toString('hex')}`;
  await mkdir(temporary, { mode: 0o700 });
  try {
    await extract(entry, path.join(temporary, 'postgres'));
    const db = await openDatabase(path.join(temporary, 'postgres'), { keyDir: settings.root, backup: false });
    const keyWarning = Boolean(db.secrets?.degraded);
    await db.close();
    return { entry, missingImages, keyWarning };
  } finally {
    await removeTree(temporary);
  }
}

type Current = { present: boolean; readable: boolean; ledger: LedgerEntry[]; sequences: Map<string, bigint>; versions: number[]; keyIds: string[] };

const sequenceSql = `SELECT schemaname, sequencename, COALESCE(last_value, 0)::text AS last, max_value::text AS max FROM pg_sequences
  WHERE schemaname NOT IN ('pg_catalog', 'information_schema')`;
type SequenceRow = { schemaname: string; sequencename: string; last: string; max: string };

/** O banco atual, sem migrar: o que foi excluído e até onde os identificadores chegaram. */
async function inspectCurrent(settings: BackupSettings): Promise<Current> {
  const current: Current = { present: await hasContent(settings.data), readable: false, ledger: [], sequences: new Map(), versions: [], keyIds: [] };
  // Sem PG_VERSION o PGlite criaria um banco novo por cima.
  if (!await isFile(path.join(settings.data, 'PG_VERSION'))) return current;
  let db: PGlite | undefined;
  try {
    db = new PGlite(settings.data, { extensions: { pg_trgm } });
    await db.waitReady;
    const query = db.query.bind(db) as Queryable['query'];
    const facts = await describe(query);
    const { rows: [table] } = await query<{ found: boolean }>("SELECT to_regclass('deletion_ledger') IS NOT NULL AS found");
    const ledger = table.found ? parseLedger((await exportLedger({ query } as Queryable)).text) : [];
    const { rows } = await query<SequenceRow>(sequenceSql);
    Object.assign(current, {
      ledger, versions: facts.versions, keyIds: facts.keyIds,
      sequences: new Map(rows.map(row => [`${row.schemaname}.${row.sequencename}`, BigInt(row.last)])), readable: true
    });
  } catch { /* corrompido: segue só com o arquivo do registro de exclusões */ }
  await db?.close().catch(() => {});
  return current;
}

/** Junta o registro do banco atual ao arquivo. Arquivo ilegível interrompe: restaurar sem ele traria de volta o que foi apagado. */
async function saveLedger(settings: BackupSettings, entries: LedgerEntry[]) {
  const text = await readFile(settings.ledger, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const all = new Map([...parseLedger(text), ...entries].map(item => [`${item.kind} ${item.ref}`, item]));
  await mkdir(path.dirname(settings.ledger), { recursive: true, mode: 0o700 });
  await replaceFile(settings.ledger, [...all.values()].map(item => JSON.stringify({ v: 1, kind: item.kind, ref: item.ref }) + '\n').join(''));
  return [...all.values()];
}

export const highestRef = (entries: LedgerEntry[]) =>
  entries.reduce((top, item) => /^\d+$/.test(item.ref) && BigInt(item.ref) > top ? BigInt(item.ref) : top, 0n);

/** Toda sequência passa do maior valor já visto: um identificador nunca é reutilizado por uma linha que uma exclusão antiga apagaria. */
export async function raiseSequences(db: Queryable, floor: bigint, others = new Map<string, bigint>(), margin = 0n) {
  const { rows } = await db.query<SequenceRow>(sequenceSql);
  for (const row of rows) {
    const own = BigInt(row.last);
    let top = others.get(`${row.schemaname}.${row.sequencename}`) ?? 0n;
    if (floor > top) top = floor;
    if (own > top) top = own;
    top += margin;
    if (top > BigInt(row.max)) top = BigInt(row.max);
    if (top > own) await db.query("SELECT setval(format('%I.%I', $1::text, $2::text)::regclass, $3::bigint, true)", [row.schemaname, row.sequencename, String(top)]);
  }
}

export type RestoreResult = {
  previous?: string; keyWarning: boolean; missingImages: number; resurrectedAccounts: number; previousReadable: boolean;
};

// Banco restaurado, ainda fora do lugar. Exclusões, sequências e credenciais são tratadas antes de ele poder atender alguém.
async function prepare(settings: BackupSettings, entry: BackupEntry, current: Current, ledger: LedgerEntry[]) {
  const staging = stagingFolder(settings.data);
  await removeTree(staging);
  await mkdir(path.join(staging, 'feed-images'), { recursive: true, mode: 0o700 });
  await extract(entry, path.join(staging, 'postgres'));
  await settings.hook?.('extracted');
  const db = await openDatabase(path.join(staging, 'postgres'), { keyDir: settings.root, backup: false });
  try {
    await syncLedgerFile(db, settings.ledger);
    const { rows: referenced } = await db.query<{ id: string }>('SELECT id::text AS id FROM post_image');
    const available = new Set(entry.manifest.images.map(image => image.name));
    const missing: string[] = [];
    for (const { id } of referenced) {
      if (available.has(id) && await linkOrCopy(path.join(entry.folder, 'feed-images', id), path.join(staging, 'feed-images', id), settings.io?.link)) continue;
      missing.push(id);
    }
    await db.transaction(async tx => {
      await raiseSequences(tx, highestRef(ledger), current.sequences, current.readable ? 0n : unknownSequenceMargin);
      // Um backup antigo traz acessos que já tinham sido encerrados. Senha e 2FA ficam as da data do backup.
      await revokeCredentials(tx, { passkeys: false });
      await tx.query('DELETE FROM account_passkey');
      await tx.query('DELETE FROM account_passkey_challenge');
      await tx.query('DELETE FROM account_recovery_pending');
      await tx.query('DELETE FROM push_subscription');
      await tx.query('UPDATE invitation SET revoked_at = clock_timestamp() WHERE used_at IS NULL AND revoked_at IS NULL');
      // Imagem apagada depois do backup: a publicação fica sem o print.
      if (missing.length) await tx.query('DELETE FROM post_image WHERE id = ANY($1::uuid[])', [missing]);
      await recordAuditStrict(tx, { action: 'backup.restore', targetKind: 'platform' });
    });
    const { rows: [left] } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM deletion_ledger l
      JOIN account a ON a.id::text = l.ref WHERE l.kind = 'account' AND a.removed_at IS NULL`);
    return { missingImages: missing.length, resurrectedAccounts: left.n, keyWarning: Boolean(db.secrets?.degraded) };
  } finally {
    await db.close();
  }
}

// Manifesto do banco atual, que passa a ser uma cópia guardada com a mesma retenção dos backups.
async function describeCurrent(settings: BackupSettings, current: Current, id: string) {
  const folder = previousFolder(settings, id);
  await mkdir(folder, { mode: 0o700 });
  const tree = await hashTree(settings.data);
  const images: FileRecord[] = [];
  for (const name of await readdir(settings.images).catch(() => [] as string[])) {
    const file = path.join(settings.images, name);
    if (uuid.test(name) && await isFile(file)) images.push({ name, size: (await lstat(file)).size, sha256: await sha256File(file) });
  }
  const manifest: Manifest = {
    v: 1, id, reason: 'before-restore', createdAt: new Date().toISOString(), schema: current.versions.at(-1) ?? 0, versions: current.versions,
    format: 'folder', ...tree, images, keyIds: current.keyIds
  };
  await replaceFile(path.join(folder, 'manifest.json'), JSON.stringify(manifest));
}

/** Só com o servidor parado: toma a trava do perfil e falha (ProfileBusy) se o banco estiver aberto. */
export async function restoreBackup(settings: BackupSettings, id: string): Promise<RestoreResult> {
  const release = await reserveProfile(settings.data);
  try {
    await resumeRestore(settings);
    const { entry } = await usable(settings, id);
    const current = await inspectCurrent(settings);
    const ledger = await saveLedger(settings, current.ledger);
    await settings.hook?.('ledger');
    let prepared: Awaited<ReturnType<typeof prepare>>;
    try {
      prepared = await prepare(settings, entry, current, ledger);
    } catch (error) {
      await removeTree(stagingFolder(settings.data));
      throw error instanceof BackupError ? error
        : new BackupError('O backup não abriu ou não pôde ser preparado. O banco atual não foi alterado.', { cause: error });
    }
    await settings.hook?.('prepared');
    const previous = `antes-${newStamp()}`;
    const marker: Marker = { v: 1, phase: 'swap', previous, hadData: current.present, hadImages: await isDirectory(settings.images) };
    // Sem banco atual, as imagens que sobraram também são guardadas (e vencem com a mesma retenção).
    if (marker.hadData || marker.hadImages) await describeCurrent(settings, current, previous);
    await settings.hook?.('before-marker');
    await writeMarker(settings, marker);
    await settings.hook?.('marker');
    try {
      await swap(settings, marker);
    } catch (error) {
      // Nada saiu do lugar (arquivo preso, por exemplo): desiste. Se algo já saiu, o marcador fica e a próxima abertura termina.
      if (marker.hadData && await hasContent(settings.data) && !await isDirectory(path.join(previousFolder(settings, previous), 'postgres'))
) await removeMarker(settings);
      throw error;
    }
    await writeMarker(settings, { ...marker, phase: 'check' });
    if (!await confirmRestored(settings, { ...marker, phase: 'check' })) {
      throw new BackupError('O banco restaurado não abriu. O banco anterior voltou ao lugar.');
    }
    await pruneLocalBackups(settings).catch(() => {});
    return { ...prepared, previousReadable: current.readable, previous: current.present ? previous : undefined };
  } finally {
    await release?.();
  }
}
