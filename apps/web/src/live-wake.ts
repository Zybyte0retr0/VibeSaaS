import type { Queryable } from './database.ts';

// Despertador do LiveHub. O payload é só tipo e id do alvo (nunca corpo nem dados pessoais) e nunca é entregue:
// quem recebe apenas antecipa o próximo tick, que busca e revalida tudo pelas consultas em lote de sempre.
// NOTIFY chega aos ouvintes só depois do commit; num rollback nada é emitido.
export const liveChannel = 'talkbyte_live';
export type LiveKind = 'channel' | 'thread' | 'direct' | 'community';

export function wakeLive(tx: Queryable, kind: LiveKind, target: string) {
  return tx.query('SELECT pg_notify($1, $2)', [liveChannel, `${kind}:${target}`]);
}
