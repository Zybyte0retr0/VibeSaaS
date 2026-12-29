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

const entry = () => new URL(import.meta.url.endsWith('.ts') ? './desktop-worker.ts' : './desktop-worker.js', import.meta.url);

/** Trabalho sem servidor (listar, conferir, restaurar) num worker à parte. Rejeita com a mensagem pronta para o usuário. */
export function runBackupTask<T>(root: string, task: 'latest' | 'preview' | 'restore', id?: string) {
  return new Promise<T>((resolve, reject) => {
    const worker = new Worker(entry(), { workerData: { root, task, id } });
    const failed = () => reject(new Error('Não foi possível concluir.'));
    worker.on('message', message => message.state === 'done' ? resolve(message.value as T) : reject(new Error(message.message)));
    worker.on('error', failed);
    worker.once('exit', failed);
  });
}

// PGlite initialization and migrations can block a JS thread. Keep Electron responsive.
export function launchBackend(root: string, onLoss: () => void) {
  const worker = new Worker(entry(), { workerData: root });
  const replies = new Map<number, (message: { value?: unknown; error?: string }) => void>();
  let requests = 0;
  let upgrading = false;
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
      } else if (message.state === 'upgrading') {
        upgrading = true;
      } else if (message.state === 'reply') {
        replies.get(message.id)?.(message);
      } else if (message.state === 'busy' || message.state === 'unavailable' || message.state === 'backup') {
        reject(new StartupFailure(message.state));
      }
    });
    worker.on('error', () => reject(new StartupFailure('unavailable')));
    worker.once('exit', () => {
      exited = true;
      finish();
      for (const reply of replies.values()) reply({ error: 'O servidor local parou.' });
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
  /** Pedidos do processo principal ao servidor local (nunca vêm direto da página). */
  function request<T>(type: 'backup-status' | 'backup-create') {
    return new Promise<T>((resolve, reject) => {
      if (exited || closing) return reject(new Error('O servidor local parou.'));
      const id = ++requests;
      replies.set(id, message => {
        replies.delete(id);
        if (message.error) reject(new Error(message.error));
        else resolve(message.value as T);
      });
      worker.postMessage({ id, type });
    });
  }
  return { ready, close, request, upgrading: () => upgrading };
}
