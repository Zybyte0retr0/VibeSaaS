import { createHash, randomBytes } from 'node:crypto';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import { createSession, hashToken, samePassword } from './auth.ts';
import type { Database, Queryable } from './database.ts';
import { boxOf, checkFactor } from './two-factor.ts';

// Verificação em duas etapas no login. Depois da senha correta de uma conta com 2FA ativa NÃO se cria sessão: cria-se um desafio
// pendente (5 min, uso único, 5 códigos errados) cujo token vai num cookie HttpOnly SameSite=Strict. Só um código TOTP (ou de
// recuperação) válido troca o desafio por uma sessão. Opcionalmente grava um "dispositivo lembrado" por 30 dias: depois dele o
// login dessa conta, nesse navegador, pede só a senha.
// Ordem de travas: desafio (FOR UPDATE) -> taxa consultiva da 2FA da conta (checkFactor) -> linhas da conta/TOTP -> taxa consultiva
// dos dispositivos lembrados. Ainda não há sessão no login; na tela de Configurações vale sessão (FOR SHARE) -> taxa -> linhas.
// Tentativas por conta: as mesmas 5 em 15 min de account_code_miss que protegem as ações sensíveis (valem para TOTP e recuperação).
// Desvio assumido: quem sabe a senha pode gastar as 5 tentativas da conta e impedir o código por até 15 min; dispositivos lembrados
// do dono (cookie) não passam pelo código e seguem entrando só com a senha.

export const challengeMinutes = 5;
export const challengeAttempts = 5;
export const trustedDays = 30;
export const trustedLimit = 20;
export const trustedMaxAge = trustedDays * 86_400;
export const challengeMaxAge = challengeMinutes * 60;
const tokenShape = /^[\w-]{43}$/;

// ---- Cookies ------------------------------------------------------------------------------------------------------------
// Desafio: um cookie por navegador (só um login pendente por vez). Dispositivo lembrado: UM COOKIE POR CONTA, com o nome
// derivado do id da conta (tb_td_<16 hex de SHA-256>). Assim duas contas no mesmo navegador não se sobrescrevem, não há mapa
// a assinar (o token de 256 bits é inforjável e só o hash fica no banco) e o cookie de uma conta nunca vale para outra: a busca
// exige token E conta. Em https o prefixo __Host- obriga Secure, Path=/ e proíbe Domain, e cookies sem prefixo são ignorados.
export const challengeCookieName = (secure: boolean) => secure ? '__Host-tb_login' : 'tb_login';
export function trustedCookieName(account: string, secure: boolean) {
  const short = createHash('sha256').update(`talkbyte.trusted:${account}`).digest('hex').slice(0, 16);
  return `${secure ? '__Host-' : ''}tb_td_${short}`;
}
export function readCookie(header: string | undefined, name: string) {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) {
      const value = part.slice(at + 1).trim();
      return tokenShape.test(value) ? value : undefined;
    }
  }
  return undefined;
}
export const loginCookie = (name: string, value: string, maxAge: number, secure: boolean) =>
  `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

/** "Navegador em Sistema", resumido do User-Agent: sem versões, IP ou identificadores. */
export function deviceLabel(userAgent: string | undefined) {
  const agent = (userAgent ?? '').slice(0, 400);
  const system = /Windows/i.test(agent) ? 'Windows' : /Android/i.test(agent) ? 'Android' : /iPhone|iPad|iPod/i.test(agent) ? 'iOS'
    : /Mac OS X|Macintosh/i.test(agent) ? 'macOS' : /CrOS/i.test(agent) ? 'ChromeOS' : /Linux|X11/i.test(agent) ? 'Linux' : '';
  const browser = /Electron\//i.test(agent) ? 'TalkByte Desktop' : /Edg(?:e|A|iOS)?\//i.test(agent) ? 'Edge' : /OPR\/|Opera/i.test(agent) ? 'Opera'
    : /Firefox\/|FxiOS/i.test(agent) ? 'Firefox' : /Chrome\/|CriOS/i.test(agent) ? 'Chrome' : /Safari\//i.test(agent) ? 'Safari' : '';
  if (browser && system) return `${browser} em ${system}`;
  return browser || system || 'Navegador desconhecido';
}

// ---- Desafio ------------------------------------------------------------------------------------------------------------
export async function twoFactorActive(db: Queryable, account: string) {
  const { rows } = await db.query('SELECT 1 FROM account_totp WHERE account_id = $1 AND enabled_at IS NOT NULL', [account]);
  return rows.length === 1;
}

// Chamado depois da senha correta. Guarda só o hash; apaga os desafios antigos desta conta (um por vez) e alguns vencidos de outras.
// `passwordHash`: a senha conferida. Se ela mudou no meio, o desafio não nasce (vem sem token).
export function startChallenge(db: Database, account: string, passwordHash: string): Promise<string | undefined> {
  const token = randomBytes(32).toString('base64url');
  return db.transaction(async tx => {
    if (!await samePassword(tx, account, passwordHash)) return undefined;
    await tx.query('DELETE FROM account_login_challenge WHERE account_id = $1', [account]);
    await tx.query(`DELETE FROM account_login_challenge WHERE token_hash IN (SELECT token_hash FROM account_login_challenge
      WHERE expires_at < clock_timestamp() ORDER BY expires_at LIMIT 20 FOR UPDATE SKIP LOCKED)`);
    await tx.query(`INSERT INTO account_login_challenge (token_hash, account_id, expires_at)
      VALUES ($1, $2, clock_timestamp() + make_interval(mins => $3::int))`, [hashToken(token), account, challengeMinutes]);
    return token;
  });
}

export async function challengeLive(db: Queryable, token: string) {
  const { rows } = await db.query(`SELECT 1 FROM account_login_challenge c JOIN account a ON a.id = c.account_id AND a.removed_at IS NULL
    WHERE c.token_hash = $1 AND c.expires_at > clock_timestamp()`, [hashToken(token)]);
  return rows.length === 1;
}

export type ChallengeResult =
  | { ok: true; session: string; trusted?: { token: string; account: string } }
  | { ok: false; reason: 'expired' | 'locked' | 'limited' | 'bad'; left?: number };

// O formato do código (6 dígitos ou código de recuperação) é conferido pelo chamador conforme a tela usada.
export function completeChallenge(db: Database, token: string, code: string, remember: boolean, userAgent: string | undefined, nowMs = Date.now()): Promise<ChallengeResult> {
  const box = boxOf(db);
  const hash = hashToken(token);
  return db.transaction(async (tx): Promise<ChallengeResult> => {
    const { rows: [challenge] } = await tx.query<{ account_id: string; attempts: number; live: boolean }>(`
      SELECT c.account_id, c.attempts, c.expires_at > clock_timestamp() AS live FROM account_login_challenge c
      JOIN account a ON a.id = c.account_id AND a.removed_at IS NULL WHERE c.token_hash = $1 FOR UPDATE OF c`, [hash]).catch(accessLockError);
    if (!challenge) return { ok: false, reason: 'expired' };
    const drop = () => tx.query('DELETE FROM account_login_challenge WHERE token_hash = $1', [hash]);
    if (!challenge.live) { await drop(); return { ok: false, reason: 'expired' }; }
    const factor = await checkFactor(box, tx, challenge.account_id, code, 'enabled', nowMs);
    if (factor === 'off') { await drop(); return { ok: false, reason: 'expired' }; }
    if (factor === 'limited') return { ok: false, reason: 'limited' };
    if (factor === 'bad') {
      const used = challenge.attempts + 1;
      if (used >= challengeAttempts) { await drop(); return { ok: false, reason: 'locked' }; }
      await tx.query('UPDATE account_login_challenge SET attempts = $2 WHERE token_hash = $1', [hash, used]);
      return { ok: false, reason: 'bad', left: challengeAttempts - used };
    }
    await drop(); // uso único
    const session = await createSession(tx, challenge.account_id, 'totp');
    if (!remember) return { ok: true, session };
    return { ok: true, session, trusted: { token: await addTrustedDevice(tx, challenge.account_id, userAgent), account: challenge.account_id } };
  }).catch(denyConflict<ChallengeResult>({ ok: false, reason: 'expired' }));
}

// ---- Dispositivos lembrados ---------------------------------------------------------------------------------------------
async function addTrustedDevice(tx: Queryable, account: string, userAgent: string | undefined) {
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.account.trusted'), hashtext($1))", [account]);
  await tx.query('DELETE FROM account_trusted_device WHERE account_id = $1 AND expires_at <= clock_timestamp()', [account]);
  // Mantém no máximo trustedLimit: apaga os mais antigos até sobrar espaço para o novo.
  await tx.query(`DELETE FROM account_trusted_device WHERE id IN (SELECT id FROM account_trusted_device
    WHERE account_id = $1 ORDER BY created_at DESC, id DESC OFFSET $2::int)`, [account, trustedLimit - 1]);
  const token = randomBytes(32).toString('base64url');
  await tx.query(`INSERT INTO account_trusted_device (account_id, token_hash, label, expires_at)
    VALUES ($1, $2, $3, clock_timestamp() + make_interval(days => $4::int))`, [account, hashToken(token), deviceLabel(userAgent), trustedDays]);
  return token;
}

/** Token válido, desta conta e não vencido: registra o uso. A busca é pelo hash (o token tem 256 bits aleatórios). */
export async function useTrustedDevice(db: Queryable, account: string, token: string) {
  const { rows } = await db.query(`UPDATE account_trusted_device SET last_used_at = clock_timestamp()
    WHERE account_id = $1 AND token_hash = $2 AND expires_at > clock_timestamp() RETURNING id`, [account, hashToken(token)]);
  return rows.length === 1;
}

export type TrustedDevice = { id: string; label: string; created: Date; lastUsed: Date; expires: Date; current: boolean };

export async function listTrustedDevices(db: Queryable, account: string, currentToken?: string): Promise<TrustedDevice[]> {
  const { rows } = await db.query<{ id: string; label: string; created_at: Date; last_used_at: Date; expires_at: Date; current: boolean }>(`
    SELECT id, label, created_at, last_used_at, expires_at, token_hash = $2 AS current FROM account_trusted_device
    WHERE account_id = $1 AND expires_at > clock_timestamp() ORDER BY created_at DESC, id DESC LIMIT 50`,
  [account, currentToken ? hashToken(currentToken) : '']);
  return rows.map(row => ({ id: row.id, label: row.label, created: row.created_at, lastUsed: row.last_used_at, expires: row.expires_at, current: row.current }));
}

// Remove um (id) ou todos. Trava a sessão antes (ordem do projeto) e devolve quantos saíram e se o cookie atual foi atingido.
export function removeTrustedDevices(db: Database, account: string, sessionToken: string, which: string | 'all', currentToken?: string) {
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(sessionToken))) return { ok: false as const };
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.account.trusted'), hashtext($1))", [account]);
    const mine = currentToken ? hashToken(currentToken) : '';
    const { rows } = which === 'all'
      ? await tx.query<{ own: boolean }>('DELETE FROM account_trusted_device WHERE account_id = $1 RETURNING token_hash = $2 AS own', [account, mine])
      : await tx.query<{ own: boolean }>('DELETE FROM account_trusted_device WHERE account_id = $1 AND id = $3::uuid RETURNING token_hash = $2 AS own', [account, mine, which]);
    return { ok: true as const, removed: rows.length, own: rows.some(row => row.own) };
  }).catch(denyConflict({ ok: false as const }));
}
