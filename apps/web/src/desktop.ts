import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { openDatabase } from './database.ts';
import { createTalkByteServer } from './server.ts';
import { parseVerifiedNative, parseVerifiedRelays } from './verified-relays.ts';

export function desktopData(root: string) {
  if (!isAbsolute(root)) throw new Error('Pasta de dados do usuário indisponível.');
  return join(root, 'TalkByte', 'postgres');
}

// Called only by the desktop main process. Never honor environment overrides for
// public origins, network interfaces, database servers or the installation path.
export async function startDesktop(root: string) {
  const path = desktopData(root);
  const relays = parseVerifiedRelays(process.env.TALKBYTE_VERIFIED_RELAYS);
  const native = parseVerifiedNative(process.env.TALKBYTE_VERIFIED_NATIVE);
  await mkdir(path, { recursive: true, mode: 0o700 });
  const db = await openDatabase(path);
  const key = randomBytes(32).toString('hex');
  const server = createTalkByteServer(db, undefined, key, relays, undefined, undefined, undefined, native);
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
