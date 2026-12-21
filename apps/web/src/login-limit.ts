import { createHash } from 'node:crypto';
import type { Database } from './database.ts';
import { raiseAlert } from './security-alerts.ts';

// Limite de senhas erradas POR CONTA, no banco (LGPD-050/051), por cima do limite por IP em memória (que não vale entre processos).
// Chave: SHA-256 do e-mail normalizado, para contas existentes e inexistentes do mesmo jeito (nada revela se a conta existe). Desvio assumido:
// quem sabe o e-mail de outra pessoa pode fazê-la esperar até 15 min ao entrar por um aparelho novo; o dono não perde o acesso (ver abaixo).
// Regra: 10 senhas erradas em 15 minutos (janela deslizante) ativam a espera. A espera começa em 30 s e dobra a cada erro além do limite, até
// 15 min, contada a partir do último erro. Durante a espera, a senha digitada (certa ou errada) de um aparelho SEM prova de confiança recebe a
// mesma resposta genérica de sempre e NÃO conta como novo erro: quem ataca não prolonga a espera sozinho. Passkey e dispositivo lembrado (cookie
// tb_td_ válido da conta, só existe com 2FA) nunca esperam: o dono segue entrando mesmo sob ataque. Sem trava por tempo indefinido nem por IP.
// Travas: advisory por chave (taxa), sem sessão (ainda não há login).

export const loginMissLimit = 10;
export const loginWindowMinutes = 15;
export const loginBaseWaitSeconds = 30;
export const loginMaxWaitSeconds = 900;
const recordCap = 50; // teto de linhas por chave dentro da janela: o contador não cresce sem limite sob ataque

export const loginKey = (email: string) => createHash('sha256').update(`talkbyte.login-key:${email.trim().toLowerCase()}`).digest('hex');

export const waitFor = (misses: number) => misses < loginMissLimit ? 0
  : Math.min(loginMaxWaitSeconds, loginBaseWaitSeconds * 2 ** Math.min(misses - loginMissLimit, 10));

export type LoginGate = { misses: number; blocked: boolean; waitSeconds: number };

/** Só leitura. `blocked` = limite atingido e a espera ainda não passou. */
export async function loginGate(db: Pick<Database, 'query'>, key: string): Promise<LoginGate> {
  const { rows: [row] } = await db.query<{ misses: number; since: number | null }>(`
    SELECT count(*)::int AS misses, extract(epoch FROM clock_timestamp() - max(at))::float8 AS since FROM login_miss
    WHERE key_hash = $1 AND at > clock_timestamp() - make_interval(mins => $2::int)`, [key, loginWindowMinutes]);
  const misses = row?.misses ?? 0;
  const wait = waitFor(misses);
  const left = Math.max(0, Math.ceil(wait - (row?.since ?? wait)));
  return { misses, blocked: wait > 0 && left > 0, waitSeconds: left };
}

/** Grava uma senha errada. Quando o contador acaba de atingir o limite e a conta existe, gera o alerta de segurança (um por janela). */
export function recordMiss(db: Database, key: string, account: string | undefined, detail: string | null): Promise<number> {
  return db.transaction(async tx => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.login.rate'), hashtext($1))", [key]);
    const count = async () => (await tx.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM login_miss WHERE key_hash = $1 AND at > clock_timestamp() - make_interval(mins => $2::int)', [key, loginWindowMinutes])).rows[0].n;
    const before = await count();
    if (before < recordCap) await tx.query('INSERT INTO login_miss (key_hash) VALUES ($1)', [key]);
    const after = before < recordCap ? before + 1 : before;
    if (account && before < loginMissLimit && after >= loginMissLimit) {
      const { rows: [recent] } = await tx.query(`SELECT 1 FROM security_alert WHERE account_id = $1 AND kind = 'login_limit'
        AND created_at > clock_timestamp() - make_interval(mins => $2::int)`, [account, loginWindowMinutes]);
      if (!recent) await raiseAlert(tx, account, 'login_limit', detail);
    }
    return after;
  });
}

/** Login completo e fora de espera: o contador da conta zera. */
export async function clearMisses(db: Database, key: string) {
  await db.query('DELETE FROM login_miss WHERE key_hash = $1', [key]);
}
