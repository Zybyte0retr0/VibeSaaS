// Backup local do banco PGlite em disco (docs/BACKUP.md). Fica no mesmo computador: protege contra atualização ruim, corrupção e engano,
// não contra perda ou roubo do disco. Cada backup é uma pasta com data.tar.gz (dumpDataDir), manifest.json e as imagens do Feed
// (link físico quando o sistema de arquivos permite). A chave do servidor (server-secret.key) NÃO entra.
// Gravação atômica: tudo numa pasta temporária, com fsync, e um único rename no fim.
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, link, lstat, mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { defaultBackupDays, defaultKeep, minBackupDays } from './backup-prune.ts';

export class BackupError extends Error {}

export const backupReasons = ['daily', 'manual', 'pre-migration', 'before-restore'] as const;
export type BackupReason = typeof backupReasons[number];
export const maxBackups = 40;
export const maxBackupBytes = 5 * 1024 ** 3;
export const staleDays = 7;
const day = 86_400_000;
const manifestLimit = 4 * 1024 * 1024;

/** `hook` e `io` existem para os testes simularem queda, disco cheio e arquivo preso por antivírus. */
export type BackupSettings = {
  data: string; root: string; dir: string; images: string; ledger: string; auto: boolean;
  hook?: (step: string) => void | Promise<void>;
  io?: { rename?: typeof rename; link?: typeof link };
};

type PathApi = Pick<typeof path, 'isAbsolute' | 'join' | 'dirname' | 'resolve' | 'relative' | 'parse'>;

const within = (parent: string, child: string, api: PathApi) => {
  const inside = api.relative(parent, child);
  return inside === '' || (inside !== '..' && !/^\.\.[\\/]/.test(inside) && !api.isAbsolute(inside));
};

/** O app de computador chama com `env` vazio: nenhuma variável muda a pasta nem desliga o backup dele. */
export function backupSettings(data: string, env: Record<string, string | undefined> = process.env, api: PathApi = path): BackupSettings {
  const target = api.resolve(data);
  const root = api.dirname(target);
  const custom = env.TALKBYTE_BACKUP_DIR;
  if (custom && !api.isAbsolute(custom)) throw new BackupError('TALKBYTE_BACKUP_DIR precisa ser um caminho absoluto.');
  const dir = custom ? api.resolve(custom) : api.join(root, 'backups');
  const ledger = env.TALKBYTE_DELETION_LEDGER_FILE ? api.resolve(env.TALKBYTE_DELETION_LEDGER_FILE) : api.join(root, 'deletion-ledger.jsonl');
  if (dir === api.parse(dir).root) throw new BackupError('A raiz do disco não pode ser a pasta de backups.');
  if (within(target, dir, api)) throw new BackupError('A pasta de backups não pode ficar dentro da pasta do banco.');
  if (within(dir, ledger, api)) throw new BackupError('O registro de exclusões não pode ficar dentro da pasta de backups.');
  return { data: target, root, dir, images: api.join(root, 'feed-images'), ledger, auto: env.TALKBYTE_BACKUP !== 'off' };
}

export type FileRecord = { name: string; size: number; sha256: string };
export type Manifest = {
  v: 1; id: string; reason: BackupReason; createdAt: string; schema: number; versions: number[];
  format: 'tar.gz' | 'folder'; size: number; sha256: string; images: FileRecord[]; keyIds: string[];
};
export type BackupEntry = { id: string; folder: string; manifest: Manifest };

const stampPattern = '\\d{8}T\\d{9}Z-[0-9a-f]{4}';
export const backupIdPattern = new RegExp(`^(?:tb-(?:daily|manual|pre-migration)|antes)-${stampPattern}$`);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;

export const newStamp = (now = new Date()) => `${now.toISOString().replace(/[-:.]/g, '')}-${randomBytes(2).toString('hex')}`;
export const previousFolder = (settings: BackupSettings, id: string) => `${settings.data}.${id}`;

export async function sha256File(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Árvore de uma pasta de banco guardada: nomes relativos (sempre com /), tamanhos e conteúdo, em ordem fixa. */
export async function hashTree(folder: string) {
  const files: string[] = [];
  const walk = async (dir: string, prefix: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), prefix + entry.name + '/');
      else if (entry.isFile()) files.push(prefix + entry.name);
    }
  };
  await walk(folder, '');
  const hash = createHash('sha256');
  let size = 0;
  for (const name of files.sort()) {
    const info = await lstat(path.join(folder, ...name.split('/')));
    size += info.size;
    hash.update(`${name}\0${info.size}\0${await sha256File(path.join(folder, ...name.split('/')))}\n`);
  }
  return { sha256: hash.digest('hex'), size };
}

const busy = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY']);

/** No Windows o antivírus ou o indexador podem segurar um arquivo por um instante: repete poucas vezes, com espera crescente. */
export async function renameRetry(from: string, to: string, operation: typeof rename = rename, attempts = 8) {
  for (let attempt = 1; ; attempt++) {
    try { await operation(from, to); return; } catch (error) {
      if (attempt >= attempts || !busy.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await pause(Math.min(50 * 2 ** (attempt - 1), 1000));
    }
  }
}

export const removeTree = (folder: string) => rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

/** O Windows não abre pasta para fsync; nos outros sistemas o rename só é durável depois dele. */
export async function syncDirectory(folder: string) {
  if (process.platform === 'win32') return;
  const handle = await open(folder, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

export async function writeDurable(file: string, data: string | Buffer) {
  const handle = await open(file, 'wx', 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Grava por cima de forma atômica (marcador, estado). */
export async function replaceFile(file: string, data: string, operation: typeof rename = rename) {
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeDurable(temporary, data);
    await renameRetry(temporary, file, operation);
    await syncDirectory(path.dirname(file));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

async function ensureDirectory(folder: string) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await chmod(folder, 0o700);
}

/** Link físico (não multiplica o disco); cópia quando o sistema de arquivos não deixa. false = a origem já foi apagada. */
export async function linkOrCopy(from: string, to: string, operation: typeof link = link) {
  try {
    await operation(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    try { await copyFile(from, to); await chmod(to, 0o600); } catch (copy) {
      if ((copy as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw copy;
    }
  }
  return true;
}

type Query = <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
export type BackupSource = { dump(): Promise<Buffer>; query: Query };

const has = async (query: Query, table: string) => (await query<{ found: boolean }>('SELECT to_regclass($1) IS NOT NULL AS found', [table])).rows[0].found;

/** O que o manifesto guarda sobre o banco: versões, imagens em uso e os identificadores (não as chaves) que cifraram segredos. */
export async function describe(query: Query) {
  const versions = await has(query, 'talkbyte_migration')
    ? (await query<{ version: number }>('SELECT version FROM talkbyte_migration ORDER BY version')).rows.map(row => row.version) : [];
  const images = await has(query, 'post_image')
    ? (await query<{ id: string }>('SELECT id::text AS id FROM post_image ORDER BY 1')).rows.map(row => row.id) : [];
  const keyIds = await has(query, 'account_totp')
    ? (await query<{ id: string }>("SELECT DISTINCT split_part(secret, ':', 2) AS id FROM account_totp WHERE secret LIKE 'v1:%' ORDER BY 1")).rows.map(row => row.id) : [];
  return { versions, images, keyIds };
}

// Um backup por vez neste processo; entre processos o banco já é de um só (profile-lock).
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(work: () => Promise<T>) => {
  const next = queue.then(work, work);
  queue = next.catch(() => {});
  return next;
};

async function removeLeftovers(settings: BackupSettings) {
  for (const name of await readdir(settings.dir)) if (name.startsWith('.tmp-')) await removeTree(path.join(settings.dir, name));
}

const statusFile = (settings: BackupSettings) => path.join(settings.dir, 'status.json');

async function noteFailure(settings: BackupSettings, failedAt: number) {
  try { await replaceFile(statusFile(settings), JSON.stringify({ failedAt: new Date(failedAt).toISOString() })); } catch { /* a pasta pode ser o problema */ }
}

export function createBackup(settings: BackupSettings, source: BackupSource, reason: Exclude<BackupReason, 'before-restore'>,
  now = new Date()): Promise<BackupEntry> {
  return serial(async () => {
    let temporary: string | undefined;
    try {
      await ensureDirectory(settings.dir);
      await removeLeftovers(settings);
      const id = `tb-${reason}-${newStamp(now)}`;
      temporary = path.join(settings.dir, `.tmp-${randomBytes(6).toString('hex')}`);
      await mkdir(temporary, { mode: 0o700 });
      // O dump segura o banco (CHECKPOINT e cópia em memória); a compressão roda fora da trava e fora do laço de eventos.
      const tar = await source.dump();
      const facts = await describe(source.query);
      const data = await promisify(gzip)(tar, { level: 1 });
      await settings.hook?.('write');
      await writeDurable(path.join(temporary, 'data.tar.gz'), data);
      const images: FileRecord[] = [];
      if (facts.images.length) {
        await mkdir(path.join(temporary, 'feed-images'), { mode: 0o700 });
        for (const name of facts.images) {
          const to = path.join(temporary, 'feed-images', name);
          if (!uuid.test(name) || !await linkOrCopy(path.join(settings.images, name), to, settings.io?.link)) continue;
          images.push({ name, size: (await lstat(to)).size, sha256: await sha256File(to) });
        }
      }
      const manifest: Manifest = {
        v: 1, id, reason, createdAt: now.toISOString(), schema: facts.versions.at(-1) ?? 0, versions: facts.versions,
        format: 'tar.gz', size: data.length, sha256: createHash('sha256').update(data).digest('hex'), images, keyIds: facts.keyIds
      };
      await writeDurable(path.join(temporary, 'manifest.json'), JSON.stringify(manifest));
      await syncDirectory(temporary);
      await settings.hook?.('publish');
      const folder = path.join(settings.dir, id);
      await renameRetry(temporary, folder, settings.io?.rename);
      temporary = undefined;
      await syncDirectory(settings.dir);
      await rm(statusFile(settings), { force: true });
      return { id, folder, manifest };
    } catch (error) {
      if (temporary) await removeTree(temporary).catch(() => {});
      await noteFailure(settings, now.getTime());
      throw error;
    }
  });
}

function parseManifest(text: string, id: string): Manifest | undefined {
  let value: Manifest;
  try { value = JSON.parse(text) as Manifest; } catch { return undefined; }
  const valid = value && value.v === 1 && value.id === id && backupReasons.includes(value.reason) && !Number.isNaN(Date.parse(value.createdAt))
    && Number.isInteger(value.schema) && Array.isArray(value.versions) && value.versions.every(Number.isInteger)
    && (value.format === 'tar.gz' || value.format === 'folder') && Number.isInteger(value.size) && typeof value.sha256 === 'string' && digest.test(value.sha256)
    && Array.isArray(value.images) && value.images.every(item => uuid.test(item?.name) && Number.isInteger(item.size) && digest.test(item.sha256))
    && Array.isArray(value.keyIds) && value.keyIds.every(item => typeof item === 'string');
  return valid ? value : undefined;
}

export async function readEntry(folder: string, id: string): Promise<BackupEntry | undefined> {
  const file = path.join(folder, 'manifest.json');
  const info = await lstat(file).catch(() => undefined);
  if (!info?.isFile() || info.size > manifestLimit) return undefined;
  const manifest = parseManifest(await readFile(file, 'utf8'), id);
  return manifest && { id, folder, manifest };
}

async function folders(dir: string) {
  return (await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  })).filter(entry => entry.isDirectory()).map(entry => entry.name);
}

/** Backups da pasta e bancos guardados por restauração, do mais novo para o mais antigo. Links e pastas estranhas são ignorados. */
export async function listBackups(settings: BackupSettings): Promise<BackupEntry[]> {
  const found: (BackupEntry | undefined)[] = [];
  for (const name of await folders(settings.dir)) {
    if (backupIdPattern.test(name) && name.startsWith('tb-')) found.push(await readEntry(path.join(settings.dir, name), name));
  }
  const prefix = path.basename(settings.data) + '.';
  for (const name of await folders(settings.root)) {
    const id = name.startsWith(prefix) ? name.slice(prefix.length) : '';
    if (backupIdPattern.test(id) && id.startsWith('antes-')) found.push(await readEntry(path.join(settings.root, name), id));
  }
  return found.filter(entry => entry !== undefined)
    .sort((a, b) => b.manifest.createdAt.localeCompare(a.manifest.createdAt) || b.id.localeCompare(a.id));
}

export async function findBackup(settings: BackupSettings, id: string) {
  const entry = (await listBackups(settings)).find(item => item.id === id);
  if (!entry) throw new BackupError('Backup não encontrado. Use a lista para ver os nomes disponíveis.');
  return entry;
}

/** Confere tamanho e SHA-256. Imagem ausente é aceita (foi apagada depois do backup); imagem alterada, não. */
export async function checkBackup(entry: BackupEntry): Promise<{ missingImages: number }> {
  const damaged = () => new BackupError('O backup está corrompido ou incompleto e não será usado.');
  const { manifest, folder } = entry;
  if (manifest.format === 'tar.gz') {
    const file = path.join(folder, 'data.tar.gz');
    const info = await lstat(file).catch(() => undefined);
    if (!info?.isFile() || info.size !== manifest.size || await sha256File(file) !== manifest.sha256) throw damaged();
  } else {
    const tree = await hashTree(path.join(folder, 'postgres')).catch(() => undefined);
    if (!tree || tree.size !== manifest.size || tree.sha256 !== manifest.sha256) throw damaged();
  }
  let missingImages = 0;
  for (const image of manifest.images) {
    const file = path.join(folder, 'feed-images', image.name);
    const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!info) missingImages++;
    else if (!info.isFile() || info.size !== image.size || await sha256File(file) !== image.sha256) throw damaged();
  }
  return { missingImages };
}

/**
 * Retenção (regras de backup-prune): vence em 35 dias, com teto de quantidade e de espaço; os 3 backups mais recentes ficam sempre;
 * o anterior a uma atualização ou a uma restauração nunca some antes do prazo mínimo de 7 dias.
 */
export async function pruneLocalBackups(settings: BackupSettings, now = Date.now(), limits: { count?: number; bytes?: number } = {}) {
  const entries = await listBackups(settings);
  const kept = new Set(entries.filter(entry => entry.manifest.format === 'tar.gz').slice(0, defaultKeep).map(entry => entry.id));
  const age = (entry: BackupEntry) => now - Date.parse(entry.manifest.createdAt);
  const locked = (entry: BackupEntry) => kept.has(entry.id)
    || ((entry.manifest.reason === 'pre-migration' || entry.manifest.reason === 'before-restore') && age(entry) < minBackupDays * day);
  const removed: string[] = [];
  const remove = async (entry: BackupEntry) => {
    await removeTree(entry.folder);
    removed.push(entry.id);
  };
  const rest: BackupEntry[] = [];
  for (const entry of entries) {
    if (!locked(entry) && age(entry) > defaultBackupDays * day) await remove(entry);
    else rest.push(entry);
  }
  let count = 0;
  let bytes = 0;
  const images = new Set<string>();
  for (const entry of rest) {
    const extra = entry.manifest.size + entry.manifest.images.reduce((sum, image) => sum + (images.has(image.name) ? 0 : image.size), 0);
    if (!locked(entry) && (count + 1 > (limits.count ?? maxBackups) || bytes + extra > (limits.bytes ?? maxBackupBytes))) {
      await remove(entry);
      continue;
    }
    count++;
    bytes += extra;
    for (const image of entry.manifest.images) images.add(image.name);
  }
  return removed;
}

/** Imagem apagada no produto também sai dos backups: eles não a seguram além do prazo. */
export async function purgeFromBackups(settings: BackupSettings, ids: string[]) {
  if (!ids.length) return;
  const targets = (await folders(settings.dir)).map(name => path.join(settings.dir, name, 'feed-images'));
  const prefix = path.basename(settings.data) + '.antes-';
  targets.push(...(await folders(settings.root)).filter(name => name.startsWith(prefix)).map(name => path.join(settings.root, name, 'feed-images')));
  for (const target of targets) for (const id of ids) if (uuid.test(id)) await rm(path.join(target, id), { force: true, maxRetries: 5, retryDelay: 100 });
}

export type BackupOverview = {
  backups: { id: string; createdAt: string; reason: BackupReason; size: number }[];
  failed: boolean; stale: boolean;
};

export async function backupOverview(settings: BackupSettings, now = Date.now()): Promise<BackupOverview> {
  const entries = await listBackups(settings);
  const last = entries.find(entry => entry.manifest.format === 'tar.gz');
  const failed = await lstat(statusFile(settings)).then(() => true, () => false);
  return {
    backups: entries.map(entry => ({
      id: entry.id, createdAt: entry.manifest.createdAt, reason: entry.manifest.reason,
      size: entry.manifest.size + entry.manifest.images.reduce((sum, image) => sum + image.size, 0)
    })),
    failed,
    stale: !last || now - Date.parse(last.manifest.createdAt) > staleDays * day
  };
}
