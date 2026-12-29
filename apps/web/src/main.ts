import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { openDatabase } from './database.ts';
import { parseTrustedProxies } from './client-ip.ts';
import { createTalkByteServer } from './server.ts';
import { syncLedgerFile } from './lifecycle.ts';
import { startBackups, type BackupSchedule } from './backup-schedule.ts';
import { lookup } from 'node:dns/promises';
import { checkExposure, parseAllowedHosts, type Exposure } from './host-guard.ts';

import { homedir } from 'node:os';
import { serverData } from './desktop.ts';

const path = resolve(serverData(process.env, process.platform, homedir()));
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
// Antes de abrir o banco ou a porta: origem pública e endereço de escuta precisam ser seguros (host-guard.ts).
let exposure: Exposure;
let allowedHosts: ReadonlySet<string>;
try {
  allowedHosts = parseAllowedHosts(process.env.TALKBYTE_ALLOWED_HOSTS);
  // Um nome em HOST é resolvido como o listen faria; vazio equivale a todos os endereços.
  const listening = host ? (await lookup(host, { all: true })).map(item => item.address) : ['::'];
  exposure = checkExposure(host, listening, process.env);
} catch (error) {
  console.error(`TalkByte: ${error instanceof Error ? error.message : 'configuração de rede inválida.'}`);
  process.exit(1);
}
const { origin, warning } = exposure;

const socket = process.env.TALKBYTE_PG_SOCKET;
if (socket === undefined) await mkdir(dirname(path), { recursive: true, mode: 0o700 });
const db = socket === undefined ? await openDatabase(path, { keyDir: dirname(path) })
  : await (await import('./postgres.ts')).openPostgres(socket, process.env.PGDATABASE ?? '', process.env.PGUSER ?? '', { keyDir: dirname(path) });
// Depois de restaurar um backup: reaplica as exclusões do registro externo antes de abrir a porta (nada apagado volta a ser servido).
if (process.env.TALKBYTE_DELETION_LEDGER_FILE) {
  try {
    const synced = await syncLedgerFile(db, process.env.TALKBYTE_DELETION_LEDGER_FILE);
    const back = Object.entries(synced.reapplied).filter(([key, value]) => key !== 'checked' && value > 0);
    console.log(`Registro de exclusões: ${synced.imported} novas, ${back.length ? 'reaplicadas ' + back.map(([key, value]) => `${key}=${value}`).join(', ') : 'nada ressurgiu'}.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Falha ao sincronizar o registro de exclusões.');
    await db.close();
    process.exit(1);
  }
}
const server = createTalkByteServer(db, origin, undefined, undefined, parseTrustedProxies(process.env.TALKBYTE_TRUSTED_PROXIES),
  undefined, undefined, allowedHosts);
// Backup local só existe com o PGlite em disco; com PostgreSQL use pg_dump (docs/BACKUP.md).
let backups: BackupSchedule | undefined;
let closing = false;
async function closeDatabase() {
  try {
    await backups?.stop();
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
server.listen(port, host, () => {
  console.log(`TalkByte escutando em ${host}:${port}`);
  if (db.backup) backups = startBackups(db, db.backup);
  if (warning) console.warn(warning);
});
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
