import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { openDatabase } from './database.ts';
import { createTalkByteServer } from './server.ts';

export function desktopData(root: string) {
  if (!isAbsolute(root)) throw new Error('Pasta de dados do usuário indisponível.');
  return join(root, 'TalkByte', 'postgres');
}

// Called only by the desktop main process. Never honor environment overrides for
// public origins, network interfaces, database servers or the installation path.
export async function startDesktop(root: string, options: { key?: string; cookie?: boolean } = {}) {
  if (options.key !== undefined && !/^[0-9a-f]{64}$/.test(options.key)) throw new Error('Credencial inválida.');
  const path = desktopData(root);
  await mkdir(path, { recursive: true, mode: 0o700 });
  const db = await openDatabase(path, { keyDir: dirname(path) });
  const key = options.key ?? randomBytes(32).toString('hex');
  const server = createTalkByteServer(db, undefined, key, undefined, undefined, options.cookie ?? false);
  let closing: Promise<void> | undefined;
  function close() {
    return closing ??= (async () => {
      if (server.listening) {
        const closed = once(server, 'close');
        server.close();
        const grace = setTimeout(() => server.closeAllConnections(), 2000);
        grace.unref();
        await closed;
        clearTimeout(grace);
      }
      await db.close();
    })();
  }
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Servidor local indisponível.');
    return { origin: `http://127.0.0.1:${address.port}`, key, close };
  } catch (error) {
    await close();
    throw error;
  }
}
