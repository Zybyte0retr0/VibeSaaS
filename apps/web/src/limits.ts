// Tetos de recursos por conta ou workspace (HANDOFF item 8 e N5). A contagem sempre roda na mesma transação
// da inserção, depois de uma trava advisory que serializa quem disputa o mesmo teto. Ordem de travas:
// sessão → taxa (advisory) → associações → recurso.
import type { Queryable } from './database.ts';

export class ResourceLimit extends Error {
  status: number;
  retryAfter?: number;
  constructor(message: string, status = 429, retryAfter?: number) { super(message); this.status = status; this.retryAfter = retryAfter; }
}

export const maxActiveInvites = 25;
export const maxChannels = 100;
export const maxFeedImportsPerHour = 30;
export const maxFeedSources = 50;
export const maxModerationPerHour = 300;
export const maxBridgeStartsPerHour = 120;
export const maxMessageChangesPerHour = 120;

// Trava de transação por (domínio, chave): quem disputa o mesmo teto espera a vez e conta depois do commit anterior.
export async function lockRate(tx: Queryable, domain: string, key: string) {
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [`talkbyte.${domain}`, key]);
}

export async function enforceStartLimit(tx: Queryable, key: string, owner: string, counted: string, label: string) {
  await lockRate(tx, key, owner);
  const { rows: [recent] } = await tx.query<{ total: number }>(counted, [owner]);
  if (Number(recent.total) >= maxBridgeStartsPerHour) {
    throw new ResourceLimit(`Limite de ${maxBridgeStartsPerHour} ${label} por hora. Aguarde para tentar de novo.`, 429, 3600);
  }
}
export const maxPinsPerRoom = 5;
