import { randomUUID } from 'node:crypto';
import { mkdir, lstat, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';

const windows = process.platform === 'win32';
export const maxFolders = 32;

export class FolderError extends Error {
  constructor(message) { super(message); this.name = 'FolderError'; }
}

const fold = value => (windows ? value.toLowerCase() : value);
const same = (a, b) => fold(a) === fold(b);
const within = (root, target) => same(root, target) ||
  fold(target).startsWith(fold(root.endsWith(sep) ? root : root + sep));

// Data of TalkByte itself (Bridge, desktop profile) and well-known credential stores: never shareable with an AI,
// whatever the caller passes. The home itself is already refused above.
function sensitivePaths(home) {
  const desktop = ['.config', 'Library/Application Support'].map(base => join(home, base, 'TalkByte'));
  for (const base of [process.env.APPDATA, process.env.XDG_CONFIG_HOME]) if (base && isAbsolute(base)) desktop.push(join(base, 'TalkByte'));
  const credentials = ['.ssh', '.gnupg', '.aws', '.claude', '.codex'].map(name => join(home, name));
  const bridge = [join(home, '.talkbyte-bridge'), ...(process.env.TALKBYTE_BRIDGE_DIR && isAbsolute(process.env.TALKBYTE_BRIDGE_DIR)
    ? [process.env.TALKBYTE_BRIDGE_DIR] : [])];
  return [...bridge, ...desktop, ...credentials];
}

async function canonical(path) {
  try { return await realpath(path); } catch { return resolve(path); }
}

export async function validateFolder(input, { home = homedir(), protectedPaths = [] } = {}) {
  if (typeof input !== 'string' || !input || input.length > 4096 || input.includes('\0')) {
    throw new FolderError('Informe um caminho de pasta válido.');
  }
  if (!isAbsolute(input)) throw new FolderError('Use o caminho absoluto da pasta.');
  let real;
  try { real = await realpath(input); } catch { throw new FolderError('A pasta não existe ou não pode ser lida.'); }
  let info;
  try { info = await stat(real); } catch { throw new FolderError('A pasta não pode ser lida.'); }
  if (!info.isDirectory()) throw new FolderError('O caminho informado não é uma pasta.');
  if (parse(real).root === real) throw new FolderError('Não é permitido autorizar a raiz do sistema.');
  const personal = await canonical(home);
  if (within(real, personal)) throw new FolderError('Não é permitido autorizar a pasta pessoal nem uma pasta que a contenha.');
  for (const item of [...protectedPaths, ...sensitivePaths(home)]) {
    const protectedPath = await canonical(item);
    if (within(real, protectedPath) || within(protectedPath, real)) {
      throw new FolderError('Esta pasta se sobrepõe a dados protegidos do TalkByte.');
    }
  }
  const label = basename(real).replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 60) || 'pasta';
  return { path: real, label };
}

export async function inside(root, target) {
  if (typeof target !== 'string' || !target || target.includes('\0') || target.length > 4096) return false;
  // The CLI may expand a leading ~ to the home directory. Never treat it as a literal folder name.
  if (target.startsWith('~')) return false;
  const full = isAbsolute(target) ? resolve(target) : resolve(root, target);
  if (!within(root, full) && !isAbsolute(target)) return false;
  const parts = [];
  let current = full;
  for (;;) {
    try { await lstat(current); break; } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') return false;
      const parent = dirname(current);
      if (parent === current) return false;
      parts.unshift(basename(current));
      current = parent;
    }
  }
  if (parts.includes('..')) return false;
  let base;
  try { base = await realpath(current); } catch { return false; }
  return within(root, join(base, ...parts));
}

export function folderStore(dir) {
  const file = join(dir, 'folders.json');
  async function read() {
    try {
      const data = JSON.parse(await readFile(file, 'utf8'));
      return Array.isArray(data) ? data.filter(item => item && typeof item.id === 'string' &&
        typeof item.path === 'string' && typeof item.label === 'string') : [];
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw new FolderError('Não foi possível ler o registro de pastas.');
    }
  }
  async function write(items) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = join(dir, `folders.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, JSON.stringify(items, null, 2), { mode: 0o600, flag: 'wx' });
      await rename(temp, file);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }
  return {
    list: read,
    async add(path, options = {}) {
      const found = await validateFolder(path, { ...options, protectedPaths: [dir, ...(options.protectedPaths ?? [])] });
      const items = await read();
      const existing = items.find(item => same(item.path, found.path));
      if (existing) return existing;
      if (items.length >= maxFolders) throw new FolderError(`Limite de ${maxFolders} pastas autorizadas atingido.`);
      const entry = { id: randomUUID(), path: found.path, label: found.label, added: new Date().toISOString() };
      await write([...items, entry]);
      return entry;
    },
    async remove(id) {
      const items = await read();
      const rest = items.filter(item => item.id !== id);
      if (rest.length === items.length) return false;
      await write(rest);
      return true;
    },
    async get(id, options = {}) {
      const entry = (await read()).find(item => item.id === id);
      if (!entry) return undefined;
      try {
        const current = await validateFolder(entry.path, { ...options, protectedPaths: [dir, ...(options.protectedPaths ?? [])] });
        return same(current.path, entry.path) ? entry : undefined;
      } catch { return undefined; }
    }
  };
}
