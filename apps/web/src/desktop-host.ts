import { Worker } from 'node:worker_threads';

export class StartupFailure extends Error {}

export async function bounded<T>(task: Promise<T>, ms: number, code: string) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new StartupFailure(code)), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

type Connection = { origin: string; key: string };

// PGlite initialization and migrations can block a JS thread. Keep Electron responsive.
export function launchBackend(root: string, onLoss: () => void) {
  const entry = import.meta.url.endsWith('.ts') ? './desktop-worker.ts' : './desktop-worker.js';
  const worker = new Worker(new URL(entry, import.meta.url), { workerData: root });
  let connected = false;
  let closing = false;
  let closed = false;
  let exited = false;
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  const ready = new Promise<Connection>((resolve, reject) => {
    worker.on('message', message => {
      if (message.state === 'ready') {
        connected = true;
        resolve({ origin: message.origin, key: message.key });
      } else if (message.state === 'closed') {
        closed = true;
      } else if (message.state === 'busy' || message.state === 'unavailable') {
        reject(new StartupFailure(message.state));
      }
    });
    worker.on('error', () => reject(new StartupFailure('unavailable')));
    worker.once('exit', () => {
      exited = true;
      finish();
      if (!connected) reject(new StartupFailure('unavailable'));
      else if (!closing) onLoss();
    });
  });
  async function close() {
    if (!closing && !exited) worker.postMessage('close');
    closing = true;
    await done;
    if (connected && !closed) throw new StartupFailure('close');
  }
  return { ready, close };
}
