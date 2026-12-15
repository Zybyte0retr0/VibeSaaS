import { eraseDueAccount } from './account-data.ts';
import type { Database } from './database.ts';
import { underPressure } from './session-cleanup.ts';

// Varredura das exclusões de conta vencidas (mesmo padrão do session-cleanup.ts): timer sem prender o processo, trava consultiva de
// transação (uma varredura por vez, mesmo entre processos), lotes pequenos e nenhuma execução sob pressão do pool. Cada conta é uma
// transação própria; uma que não pode ser excluída (dono de workspace ou comunidade com outras pessoas) fica agendada, com o motivo
// gravado, e só volta à fila depois de uma hora, para não ocupar o lote para sempre.
export const deletionSweepBatch = 10;
export const deletionSweepInterval = 10 * 60_000;
const maxBatches = 5;

// Retorna quantas contas excluiu; -1 se outra varredura estava rodando; -2 se o pool estava sob pressão.
export async function sweepDeletions(db: Database, batch = deletionSweepBatch) {
  let total = 0;
  for (let round = 0; round < maxBatches; round++) {
    if (underPressure(db)) return total || -2;
    const { rows } = await db.query<{ id: string }>(`
      SELECT id FROM account WHERE deletion_due_at <= clock_timestamp() AND removed_at IS NULL
        AND (deletion_retry_at IS NULL OR deletion_retry_at <= clock_timestamp())
      ORDER BY deletion_due_at, id LIMIT $1::int`, [batch]);
    let removed = 0;
    for (const { id } of rows) {
      const result = await eraseDueAccount(db, id, true);
      if (result.ok) removed++;
      else if (result.reason === 'busy') return total + removed || -1;
    }
    total += removed;
    if (rows.length < batch) break;
  }
  return total;
}

export function startDeletionSweep(db: Database, intervalMs = deletionSweepInterval) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await sweepDeletions(db); } catch { console.error('Falha ao executar exclusões de conta vencidas.'); }
    finally { running = false; }
  };
  void run();
  const timer = setInterval(() => void run(), intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
