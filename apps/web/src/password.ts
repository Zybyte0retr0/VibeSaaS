import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { totalmem } from 'node:os';
import type { Queryable } from './database.ts';

// Senhas com scrypt em formato versionado: `scrypt$ln=17,r=8,p=1$<sal>$<chave>`. N = 2^17, r = 8, p = 1 é a primeira opção da OWASP
// (Password Storage Cheat Sheet); cada cálculo usa 128 MiB. O formato antigo `<sal>:<chave>` (N = 2^14, padrão do Node) continua valendo e é
// regravado no login correto. A conferência sempre faz um cálculo de cada formato (um deles descartável), então conta antiga, conta nova e
// conta inexistente custam o mesmo.

export type ScryptCost = { ln: number; r: number; p: number };
export const currentCost: ScryptCost = { ln: 17, r: 8, p: 1 };
const legacyCost: ScryptCost = { ln: 14, r: 8, p: 1 };
const testCost: ScryptCost = { ln: 10, r: 8, p: 1 };
const keyBytes = 64;

/** Custo reduzido só dentro do executor de testes do Node E rodando o fonte `.ts`: o servidor compilado nunca o usa. Não há opção para ligar. */
export function scryptCost(env: NodeJS.ProcessEnv = process.env, source: string = import.meta.url): ScryptCost {
  return env.NODE_TEST_CONTEXT && source.endsWith('.ts') ? testCost : currentCost;
}

export class PasswordBusy extends Error {
  status = 503;
  retryAfter = 5;
  constructor() { super('O servidor está ocupado conferindo senhas. Aguarde alguns segundos e tente de novo.'); }
}

// Fila curta: limita a memória (128 MiB por cálculo em andamento) e devolve erro claro em vez de acumular pedidos sem fim.
export function passwordQueue(concurrency: number, maxWaiting: number, waitMs: number) {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async function run<T>(work: () => Promise<T>): Promise<T> {
    if (running >= concurrency) {
      if (waiting.length >= maxWaiting) throw new PasswordBusy();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { waiting.splice(waiting.indexOf(enter), 1); reject(new PasswordBusy()); }, waitMs);
        const enter = () => { clearTimeout(timer); resolve(); };
        waiting.push(enter);
      });
    } else running++;
    // A vaga passa direto ao próximo da fila: `running` só diminui quando não há ninguém esperando.
    try { return await work(); } finally { const next = waiting.shift(); if (next) next(); else running--; }
  };
}

const queued = passwordQueue(totalmem() < 6 * 1024 ** 3 ? 1 : 2, 16, 10_000);

function derive(password: string, salt: string | Buffer, { ln, r, p }: ScryptCost) {
  const N = 2 ** ln;
  const options: ScryptOptions = { N, r, p, maxmem: 128 * r * (N + p + 2) };
  return new Promise<Buffer>((resolve, reject) => scrypt(password, salt, keyBytes, options, (error, key) => error ? reject(error) : resolve(key)));
}

type Parsed = { legacy: boolean; cost: ScryptCost; salt: string | Buffer; key: Buffer };

function parse(encoded: string): Parsed | undefined {
  const versioned = /^scrypt\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([0-9a-f]{32})\$([0-9a-f]{128})$/.exec(encoded);
  if (versioned) {
    const [ln, r, p] = [Number(versioned[1]), Number(versioned[2]), Number(versioned[3])];
    // Limites: um valor adulterado no banco não pode pedir memória ou tempo sem fim.
    if (ln < 10 || ln > 18 || r !== 8 || p < 1 || p > 5) return;
    return { legacy: false, cost: { ln, r, p }, salt: Buffer.from(versioned[4], 'hex'), key: Buffer.from(versioned[5], 'hex') };
  }
  const old = /^([0-9a-f]{32}):([0-9a-f]{128})$/.exec(encoded);
  // No formato antigo o sal é o próprio texto hexadecimal.
  if (old) return { legacy: true, cost: legacyCost, salt: old[1], key: Buffer.from(old[2], 'hex') };
}

export function hashPassword(password: string) {
  return queued(async () => {
    const cost = scryptCost();
    const salt = randomBytes(16);
    const key = await derive(password, salt, cost);
    return `scrypt$ln=${cost.ln},r=${cost.r},p=${cost.p}$${salt.toString('hex')}$${key.toString('hex')}`;
  });
}

/** `encoded` ausente (conta inexistente) ou ilegível: faz o mesmo trabalho e devolve false. */
export function verifyPassword(password: string, encoded: string | undefined) {
  return queued(async () => {
    const stored = encoded === undefined ? undefined : parse(encoded);
    const current = scryptCost();
    const old = current === currentCost ? legacyCost : current;
    const decoy = randomBytes(16);
    const first = await derive(password, stored && !stored.legacy ? stored.salt : decoy, stored && !stored.legacy ? stored.cost : current);
    const second = await derive(password, stored?.legacy ? stored.salt : decoy, stored?.legacy ? stored.cost : old);
    if (!stored) return false;
    return timingSafeEqual(stored.key, stored.legacy ? second : first);
  });
}

export function needsRehash(encoded: string) {
  const stored = parse(encoded);
  const { ln, r, p } = scryptCost();
  return !stored || stored.legacy || stored.cost.ln !== ln || stored.cost.r !== r || stored.cost.p !== p;
}

/** Regrava o hash antigo depois de um login correto e devolve o novo (undefined se não gravou). Condicional: nunca sobrescreve uma senha trocada enquanto isso. */
export async function upgradePassword(db: Queryable, account: string, password: string, previous: string) {
  let next: string;
  try { next = await hashPassword(password); } catch (error) {
    if (error instanceof PasswordBusy) return; // fica para o próximo login
    throw error;
  }
  return (await db.query('UPDATE account SET password = $3 WHERE id = $1 AND password = $2', [account, previous, next])).affectedRows ? next : undefined;
}
