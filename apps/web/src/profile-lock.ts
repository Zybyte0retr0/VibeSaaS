import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, realpath } from 'node:fs/promises';
import { createServer } from 'node:net';

export class ProfileBusy extends Error {
  constructor() {
    super('O perfil já está aberto. Feche a outra instância do TalkByte e tente novamente.');
  }
}

// Bind an OS-owned name, not a TCP port or a stale PID file. No data is exchanged.
export async function reserveProfile(path: string) {
  if (path === 'memory://' || !['linux', 'win32'].includes(process.platform)) return;
  await mkdir(path, { recursive: true, mode: 0o700 });
  const canonical = await realpath(path);
  const windows = process.platform === 'win32';
  const id = createHash('sha256').update(windows ? canonical.toLowerCase() : canonical).digest('hex');
  const address = windows ? `\\\\.\\pipe\\talkbyte-${id}` : `\0talkbyte-${id}`;
  const server = createServer(socket => socket.destroy());
  try {
    server.listen({ path: address, exclusive: true });
    await once(server, 'listening');
    server.unref();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') throw new ProfileBusy();
    throw error;
  }
  return () => new Promise<void>((resolve, reject) =>
    server.close(error => error ? reject(error) : resolve()));
}
