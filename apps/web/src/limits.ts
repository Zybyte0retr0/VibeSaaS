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
export const maxSavedMessages = 500;

// Taxas em memória (rate-limit.ts), por janela deslizante: [máximo, janela em ms]. Várias janelas = rajada e teto sustentado.
// Por conta nas escritas; folgadas para uso humano intenso. Por endereço só onde ainda não há conta.
const second = 1000, minute = 60 * second, hour = 60 * minute;
export const rates = {
  // Escritas com sessão (chave: conta).
  send: [[20, 10 * second], [60, minute]],
  toggle: [[30, 10 * second], [120, minute]],
  pin: [[10, 10 * second], [30, minute]],
  change: [[20, 10 * second], [maxMessageChangesPerHour, hour]],
  accountForm: [[15, minute]],
  // Ligação de voz: entrar, sinalização (ofertas e candidatos de até 5 pares) e mudo/sinal de vida.
  callJoin: [[10, 10 * second], [40, minute]],
  callSignal: [[300, 10 * second], [900, minute]],
  callState: [[40, 10 * second], [180, minute]],
  inviteFailure: [[10, 10 * minute]],
  // Antes do login (chave: endereço). `passwordCost` limita o custo do scrypt; 900 por hora mantém o teto antigo de adivinhação.
  passwordCost: [[60, minute], [900, hour]],
  loginFailure: [[15, minute]],
  // "Perdi o acesso": por endereço e por (conta informada + endereço). Nunca só por conta: um terceiro não tranca a recuperação do dono.
  recovery: [[10, 15 * minute]],
  recoveryAccount: [[5, 15 * minute]],
  codeCost: [[60, minute]],
  codeFailure: [[15, minute]],
  passkey: [[60, minute]],
  signupCreated: [[30, hour]],
  signupRefused: [[15, 10 * minute]],
  // Credenciais de alta entropia (dispositivo, pareamento, acompanhamento): só a falha conta e a válida sempre passa.
  secretFailure: [[15, minute]],
  anonymousStream: [[120, minute]]
} as const;

// Tetos globais de fluxos ao vivo (o processo é único). Bem acima dos tetos por conta (12 físicos e 64 canais no fluxo único).
export const streamCaps = { physical: 5000, channels: 20000 };
