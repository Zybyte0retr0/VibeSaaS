import { createInterface } from 'node:readline';
import { startDesktop } from './desktop.ts';
import { ProfileBusy } from './profile-lock.ts';

// Processo filho da versão Tauri. Mesma função do desktop-worker.ts (Electron), mas por stdin/stdout privados:
// linha 1 de stdin = JSON {root, key} (a chave efêmera nasce no processo Rust e nunca passa por argv nem pelo ambiente).
// Depois, a linha "close" ou o fim de stdin (processo pai morto) fecha o banco e encerra. stdout só leva linhas JSON de estado.
const send = (message: Record<string, string>) => process.stdout.write(JSON.stringify(message) + '\n');
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const first = await lines.next();

let runtime: Awaited<ReturnType<typeof startDesktop>> | undefined;
try {
  const input = JSON.parse(first.value ?? '') as { root?: unknown; key?: unknown };
  if (typeof input.root !== 'string' || typeof input.key !== 'string') throw new Error('Inicialização inválida.');
  runtime = await startDesktop(input.root, { key: input.key, cookie: true });
  send({ state: 'ready', origin: runtime.origin });
} catch (error) {
  send({ state: error instanceof ProfileBusy ? 'busy' : 'unavailable' });
  process.exit(1);
}

for await (const line of lines) if (line.trim() === 'close') break;
try {
  await runtime.close();
  send({ state: 'closed' });
  process.exit(0);
} catch {
  send({ state: 'close-error' });
  process.exit(1);
}
