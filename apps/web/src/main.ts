import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { openDatabase } from './database.ts';
import { createTalkByteServer } from './server.ts';
import { loadPushConfig } from './web-push.ts';
import { parseVerifiedNative, parseVerifiedRelays } from './verified-relays.ts';

import { desktopData } from './desktop.ts';

const path = resolve(process.env.TALKBYTE_DATA ?? (process.platform === 'win32'
  ? desktopData(process.env.APPDATA ?? '') : '.talkbyte/postgres'));
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
const origin = process.env.TALKBYTE_PUBLIC_ORIGIN
  ? new URL(process.env.TALKBYTE_PUBLIC_ORIGIN).origin : undefined;

const socket = process.env.TALKBYTE_PG_SOCKET;
if (socket === undefined) await mkdir(dirname(path), { recursive: true, mode: 0o700 });
const db = socket === undefined ? await openDatabase(path)
  : await (await import('./postgres.ts')).openPostgres(socket, process.env.PGDATABASE ?? '', process.env.PGUSER ?? '');
const push = await loadPushConfig();
if (process.env.TALKBYTE_PUSH_KEYS && !push) console.error('Chaves de push inválidas: notificações push desativadas.');
const server = createTalkByteServer(db, origin, undefined, parseVerifiedRelays(process.env.TALKBYTE_VERIFIED_RELAYS), undefined, push, undefined, parseVerifiedNative(process.env.TALKBYTE_VERIFIED_NATIVE));
let closing = false;
async function closeDatabase() {
  try {
    await db.close();
  } catch {
    console.error('Falha ao fechar o banco local.');
    process.exitCode = 1;
  }
}
server.on('error', error => {
  console.error(error.message);
  process.exitCode = 1;
  if (!closing) {
    closing = true;
    void closeDatabase();
  }
});
server.listen(port, host, () => console.log(`TalkByte escutando em ${host}:${port}`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    if (closing) return;
    closing = true;
    // Give in-flight HTTP requests a short grace period. SSE connections
    // otherwise hold the foreground process indefinitely.
    const deadline = setTimeout(() => server.closeAllConnections(), 2000);
    deadline.unref();
    server.close(() => {
      clearTimeout(deadline);
      void closeDatabase();
    });
  });
}
