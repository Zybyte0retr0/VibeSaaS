// Com o servidor de pé: um backup por dia e o registro de exclusões sempre em dia no arquivo (sem ele, restaurar ressuscita dados apagados).
// Nada aqui atrasa a abertura; falha vai ao log sem caminho nem conteúdo e a próxima rodada tenta de novo.
import { backupOverview, createBackup, listBackups, pruneLocalBackups, type BackupSettings } from './backup.ts';
import type { Database } from './database.ts';
import { exportLedger, parseLedger, syncLedgerFile } from './lifecycle.ts';
import { highestRef, raiseSequences } from './restore.ts';

const day = 86_400_000;
const retryAfter = 3_600_000;

export type BackupSchedule = ReturnType<typeof startBackups>;

export function startBackups(db: Database, settings: BackupSettings, options: { delayMs?: number; intervalMs?: number; now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  let mark: string | undefined;
  let failedAt = 0;
  let running: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>) => {
    const next = running.then(work, work);
    running = next.catch(() => {});
    return next;
  };

  // `force` no fechamento e antes de um backup; nas rodadas, só quando o banco registrou uma exclusão nova.
  async function ledger(force = false) {
    const { rows: [row] } = await db.query<{ last: string }>("SELECT COALESCE(max(id), 0)::text AS last FROM deletion_ledger");
    if (!force && row.last === mark) return;
    const synced = await syncLedgerFile(db, settings.ledger);
    // Entradas que o banco não conhecia (pasta trocada à mão): os identificadores delas não podem voltar a ser usados.
    if (synced.imported) await raiseSequences(db, highestRef(parseLedger((await exportLedger(db)).text)));
    mark = row.last;
  }
  const keepLedger = (force = false) => ledger(force).catch(() => console.error('Falha ao gravar o registro de exclusões.'));

  async function backup(reason: 'daily' | 'manual') {
    if (!db.dump) throw new Error('Este banco não tem backup local.');
    await keepLedger(true);
    const entry = await createBackup(settings, { dump: db.dump, query: db.query.bind(db) }, reason, new Date(now()));
    await pruneLocalBackups(settings, now()).catch(() => console.error('Falha na retenção dos backups.'));
    return entry;
  }

  const tick = () => serial(async () => {
    try {
      await keepLedger();
      await pruneLocalBackups(settings, now());
      if (!settings.auto || now() - failedAt < retryAfter) return;
      const last = (await listBackups(settings)).find(entry => entry.manifest.format === 'tar.gz');
      if (!last || now() - Date.parse(last.manifest.createdAt) >= day) await backup('daily');
    } catch {
      failedAt = now();
      console.error('Falha no backup automático do banco.');
    }
  });

  const first = setTimeout(() => void tick(), options.delayMs ?? 10_000);
  const timer = setInterval(() => void tick(), options.intervalMs ?? 600_000);
  first.unref();
  timer.unref();
  return {
    tick,
    create: () => serial(() => backup('manual')),
    overview: () => backupOverview(settings, now()),
    /** Antes de fechar o banco: espera o backup em curso e grava o registro de exclusões. */
    async stop() {
      clearTimeout(first);
      clearInterval(timer);
      await serial(() => keepLedger(true));
    }
  };
}
