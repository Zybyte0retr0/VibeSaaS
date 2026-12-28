import { parentPort, workerData } from 'node:worker_threads';
import { BackupError, backupSettings, checkBackup, listBackups } from './backup.ts';
import { PreMigrationBackupFailed } from './database.ts';
import { desktopData, startDesktop } from './desktop.ts';
import { ProfileBusy } from './profile-lock.ts';
import { previewRestore, restoreBackup } from './restore.ts';

const port = parentPort;
const task = typeof workerData === 'string' ? undefined : workerData as { root: string; task: 'latest' | 'preview' | 'restore'; id?: string };
if (!port || (typeof workerData !== 'string' && typeof task?.root !== 'string')) throw new Error('Inicialização inválida.');

// Só o texto dos erros previstos sai daqui: os demais podem citar caminhos.
const reason = (error: unknown) => error instanceof BackupError || error instanceof ProfileBusy ? error.message
  : 'Não foi possível concluir. Confira o espaço livre e as permissões.';

// Tarefas sem servidor: o banco pode nem abrir (diálogo de falha) ou já ter sido fechado (restauração).
async function runTask(input: NonNullable<typeof task>) {
  const settings = backupSettings(desktopData(input.root), {});
  if (input.task === 'restore') return restoreBackup(settings, input.id!);
  if (input.task === 'preview') {
    const plan = await previewRestore(settings, input.id!);
    return { createdAt: plan.entry.manifest.createdAt, keyWarning: plan.keyWarning };
  }
  // O backup mais recente que confere. O banco guardado antes de uma restauração fica de fora: pode ser justamente o quebrado.
  for (const entry of (await listBackups(settings)).filter(item => item.manifest.format === 'tar.gz')) {
    if (await checkBackup(entry).then(() => true, () => false)) return { id: entry.id, createdAt: entry.manifest.createdAt };
  }
  return undefined;
}

if (task) {
  try { port.postMessage({ state: 'done', value: await runTask(task) }); }
  catch (error) { port.postMessage({ state: 'failed', message: reason(error) }); }
  port.close();
} else {
  try {
    const runtime = await startDesktop(workerData as string, () => port.postMessage({ state: 'upgrading' }));
    port.on('message', async message => {
      if (message === 'close') {
        try {
          await runtime.close();
          port.postMessage({ state: 'closed' });
        } catch {
          port.postMessage({ state: 'close-error' });
        } finally {
          port.close();
        }
        return;
      }
      const { id, type } = message as { id: number; type: string };
      try {
        if (type === 'backup-create') await runtime.backups.create();
        else if (type !== 'backup-status') throw new Error('Pedido desconhecido.');
        port.postMessage({ state: 'reply', id, value: await runtime.backups.overview() });
      } catch (error) {
        port.postMessage({ state: 'reply', id, error: reason(error) });
      }
    });
    // This private channel is never exposed to the renderer.
    port.postMessage({ state: 'ready', key: runtime.key, origin: runtime.origin });
  } catch (error) {
    port.postMessage({ state: error instanceof ProfileBusy ? 'busy' : error instanceof PreMigrationBackupFailed ? 'backup' : 'unavailable' });
    port.close();
  }
}
