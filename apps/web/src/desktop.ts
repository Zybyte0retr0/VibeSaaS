import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import path, { dirname } from 'node:path';
import { backupSettings } from './backup.ts';
import { startBackups } from './backup-schedule.ts';
import { openDatabase } from './database.ts';
import { createTalkByteServer } from './server.ts';

// Raiz de dados do usuário do servidor (main.ts). No Windows usa APPDATA ou, se faltar,
// <perfil>\\AppData\\Roaming; sem nenhum dos dois, falha com mensagem clara.
export function userDataRoot(env: Record<string, string | undefined>, platform: string, home: string,
  api: Pick<typeof path, 'isAbsolute' | 'join'> = platform === 'win32' ? path.win32 : path): string | undefined {
  if (platform !== 'win32') return undefined;
  if (env.APPDATA && api.isAbsolute(env.APPDATA)) return env.APPDATA;
  if (home && api.isAbsolute(home)) return api.join(home, 'AppData', 'Roaming');
  throw new Error('Não foi possível achar a pasta de dados do Windows: a variável APPDATA não existe e o perfil do usuário é inválido. Defina TALKBYTE_DATA com uma pasta sua ou execute em uma conta normal do Windows.');
}

export function desktopData(root: string, api: Pick<typeof path, 'isAbsolute' | 'join'> = path) {
  if (!api.isAbsolute(root)) throw new Error('Pasta de dados do usuário indisponível.');
  return api.join(root, 'TalkByte', 'postgres');
}

// Pasta do banco do servidor, a mesma para main.ts e para os comandos de manutenção (scripts/).
export function serverData(env: Record<string, string | undefined>, platform: string, home: string): string {
  return env.TALKBYTE_DATA ?? (platform === 'win32'
    ? desktopData(userDataRoot(env, platform, home) ?? '', path.win32) : '.talkbyte/postgres');
}

// Called only by the desktop main process. Never honor environment overrides for
// public origins, network interfaces, database servers or the installation path.
export async function startDesktop(root: string, onPreMigrationBackup?: () => void) {
  const data = desktopData(root);
  await mkdir(data, { recursive: true, mode: 0o700 });
  // `{}`: nenhuma variável de ambiente muda a pasta, o registro de exclusões nem desliga o backup do app instalado.
  const db = await openDatabase(data, { keyDir: dirname(data), backup: backupSettings(data, {}), onPreMigrationBackup });
  const backups = startBackups(db, db.backup!);
  const key = randomBytes(32).toString('hex');
  const server = createTalkByteServer(db, undefined, key);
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
      await backups.stop();
      await db.close();
    })();
  }
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Servidor local indisponível.');
    return { origin: `http://127.0.0.1:${address.port}`, key, close, backups };
  } catch (error) {
    await close();
    throw error;
  }
}
