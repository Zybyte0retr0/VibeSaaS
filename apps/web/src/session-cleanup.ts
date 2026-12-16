import type { Database } from './database.ts';

// Limpeza de sessões vencidas. Sessão encerrada pelo usuário já é apagada na saída; as vencidas ficavam na tabela.
// Cada lote é uma transação curta: trava consultiva exclusiva de transação (nome estável) para nunca haver duas limpezas
// ao mesmo tempo (nem em processos diferentes), SKIP LOCKED para não esperar linha de ninguém, e nenhuma trava longa.
// Sessão válida nunca entra: o filtro é expires_at < agora - retenção. Quem usa a sessão já a trata como inexistente
// depois de expires_at (toda consulta confere expires_at > now()), então as conexões ao vivo se fecham pela revalidação.
// Linhas trocadas pela rotação (rotated_to preenchido) ficam 2 dias a mais: são a marca que detecta a reutilização do token antigo.
export const sessionRetentionSeconds = 3600;
export const sessionCleanupBatch = 500;
export const sessionCleanupInterval = 10 * 60_000;
const maxBatches = 20;

export function underPressure(db: Database) {
  const pressure = db.pressure?.();
  return Boolean(pressure && (pressure.waiting > 0 || pressure.busy >= pressure.capacity - 1));
}

// Retorna quantas sessões apagou; -1 se outra limpeza estava rodando; -2 se o pool estava sob pressão.
export async function cleanupSessions(
  db: Database, retentionSeconds = sessionRetentionSeconds, batch = sessionCleanupBatch
) {
  let total = 0;
  for (let round = 0; round < maxBatches; round++) {
    if (underPressure(db)) return total || -2;
    const removed = await db.transaction(async tx => {
      const { rows: [lock] } = await tx.query<{ locked: boolean }>(
        "SELECT pg_try_advisory_xact_lock(hashtext('talkbyte.session.cleanup'), 1) AS locked");
      if (!lock?.locked) return -1;
      const result = await tx.query(`
        DELETE FROM session WHERE token_hash IN (
          SELECT token_hash FROM session
          WHERE expires_at < clock_timestamp() - make_interval(secs => $1::int)
            AND (rotated_to IS NULL OR rotated_at < clock_timestamp() - interval '2 days')
          ORDER BY expires_at LIMIT $2::int FOR UPDATE SKIP LOCKED
        )`, [retentionSeconds, batch]);
      return result.affectedRows ?? 0;
    });
    if (removed < 0) return total || -1;
    total += removed;
    if (removed < batch) break;
  }
  return total;
}

// Uma vez agora e a cada intervalo. Nunca sobrepõe a si mesma; erro não derruba o servidor nem registra dados.
export function startSessionCleanup(db: Database, intervalMs = sessionCleanupInterval, retentionSeconds = sessionRetentionSeconds) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await cleanupSessions(db, retentionSeconds); } catch { console.error('Falha ao limpar sessões vencidas.'); }
    finally { running = false; }
  };
  void run();
  const timer = setInterval(() => void run(), intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
