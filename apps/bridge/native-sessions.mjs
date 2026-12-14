import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { bridgeDirectory } from './private-device.mjs';

// Native session ids stay on this computer only: 0600 file inside a 0700 directory, never sent to the server.
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const key = /^[\da-f-]{36}:[\da-f-]{36}$/i;
const native = { 'claude-code': uuid, codex: /^[\w-]{1,128}$/ };
const limit = 256;
const windows = process.platform === 'win32';

const valid = (name, entry) => key.test(name) && uuid.test(name.slice(0, 36)) && uuid.test(name.slice(37)) &&
  entry !== null && typeof entry === 'object' && Object.hasOwn(native, entry.adapter) &&
  typeof entry.native === 'string' && native[entry.adapter].test(entry.native) && Number.isSafeInteger(entry.updated);

export function nativeSessions(directory = bridgeDirectory) {
  const file = join(directory, 'native-sessions.json');
  let queue = Promise.resolve();
  const exclusive = work => {
    const run = queue.then(work);
    queue = run.catch(() => {});
    return run;
  };

  async function load() {
    let metadata;
    try { metadata = await lstat(file); } catch (error) {
      if (error.code === 'ENOENT') return new Map();
      throw error;
    }
    if (!metadata.isFile() || metadata.size > 262_144 || (!windows && ((metadata.mode & 0o077) !== 0 || metadata.uid !== process.getuid()))) {
      return new Map();
    }
    const handle = await open(file, constants.O_RDONLY | (windows ? 0 : constants.O_NOFOLLOW));
    try {
      const raw = JSON.parse(await handle.readFile('utf8'));
      const entries = Object.entries(raw?.entries ?? {}).filter(([name, entry]) => valid(name, entry));
      return new Map(entries);
    } catch { return new Map(); } finally { await handle.close(); }
  }

  async function save(entries) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const ordered = [...entries].sort((a, b) => b[1].updated - a[1].updated).slice(0, limit);
    const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    const handle = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    try {
      await handle.writeFile(JSON.stringify({ entries: Object.fromEntries(ordered) }), 'utf8');
      await handle.close();
      await rename(temporary, file);
    } catch (error) {
      await handle.close().catch(() => {});
      await rm(temporary, { force: true });
      throw error;
    }
  }

  const name = (connection, chat) => {
    if (typeof connection !== 'string' || typeof chat !== 'string' || !uuid.test(connection) || !uuid.test(chat)) {
      throw new Error('Identificadores inválidos.');
    }
    return `${connection.toLowerCase()}:${chat.toLowerCase()}`;
  };

  return {
    get: (connection, chat, adapter) => exclusive(async () => {
      const entry = (await load()).get(name(connection, chat));
      return entry?.adapter === adapter ? entry.native : undefined;
    }),
    set: (connection, chat, adapter, id) => exclusive(async () => {
      const entries = await load();
      // Strictly increasing, so the order of use is never ambiguous within one millisecond.
      const entry = { adapter, native: id, updated: Math.max(Date.now(), ...[...entries.values()].map(item => item.updated + 1)) };
      const label = name(connection, chat);
      if (!valid(label, entry)) throw new Error('Sessão nativa inválida.');
      entries.delete(label);
      entries.set(label, entry);
      await save(entries);
    }),
    forget: (connection, chat) => exclusive(async () => {
      const entries = await load();
      if (entries.delete(name(connection, chat))) await save(entries);
    }),
    forgetAll: () => exclusive(async () => { await rm(file, { force: true }); })
  };
}
