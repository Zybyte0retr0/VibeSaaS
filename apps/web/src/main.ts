import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { openDatabase } from './database.ts';
import { createTalkByteServer } from './server.ts';

const path = resolve(process.env.TALKBYTE_DATA ?? '.talkbyte/postgres');
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
const origin = process.env.TALKBYTE_PUBLIC_ORIGIN
  ? new URL(process.env.TALKBYTE_PUBLIC_ORIGIN).origin : undefined;

await mkdir(dirname(path), { recursive: true, mode: 0o700 });
const db = await openDatabase(path);
const server = createTalkByteServer(db, origin);
server.on('error', async error => {
  console.error(error.message);
  process.exitCode = 1;
  await db.close();
});
server.listen(port, host, () => console.log(`TalkByte escutando em ${host}:${port}`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(async () => { await db.close(); }));
}
