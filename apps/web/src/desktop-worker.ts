import { parentPort, workerData } from 'node:worker_threads';
import { startDesktop } from './desktop.ts';
import { ProfileBusy } from './profile-lock.ts';

const port = parentPort;
if (!port || typeof workerData !== 'string') throw new Error('Inicialização inválida.');

try {
  const runtime = await startDesktop(workerData);
  port.once('message', async () => {
    try {
      await runtime.close();
      port.postMessage({ state: 'closed' });
    } catch {
      port.postMessage({ state: 'close-error' });
    } finally {
      port.close();
    }
  });
  // This private channel is never exposed to the renderer.
  port.postMessage({ state: 'ready', key: runtime.key, origin: runtime.origin });
} catch (error) {
  port.postMessage({ state: error instanceof ProfileBusy ? 'busy' : 'unavailable' });
  port.close();
}
