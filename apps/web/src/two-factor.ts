import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { denyConflict, endOtherSessions, lockAccountSessions, lockSession, refusePhone } from './access-lock.ts';
import { hashPassword, hashToken, verifyPassword } from './auth.ts';
import type { Database, Queryable } from './database.ts';
import { revokeCredentials } from './revocation.ts';
import { SecretKeyError, type SecretBox } from './secret-box.ts';
import { totpContext } from './secrets-migration.ts';
import { consumeStepUp, type StepUpPurpose } from './stepup.ts';

// Verificação em duas etapas (TOTP, RFC 6238: HMAC-SHA-1, 6 dígitos, passo de 30 s, janela de ±1 passo) e códigos de recuperação.
// Protege o LOGIN (login.ts: desafio pendente depois da senha) e AÇÕES SENSÍVEIS (exclusão da conta, exportação, troca de senha,
// desativação). Sem e-mail de recuperação, o dono sem código perde a conta: por isso os 8 códigos de recuperação
// e a ativação só com a senha digitada na hora. Trocar a senha ou desativar a 2FA apaga os dispositivos lembrados.
// Ativar ou desativar encerra as outras sessões da conta. Ordem de travas: sessão (FOR SHARE, ou todas as da conta FOR UPDATE) -> trava consultiva por conta -> linhas da conta/TOTP.

export const missLimit = 5;
export const missWindowMinutes = 15;
export const recoveryCodeCount = 8;
const stepSeconds = 30;
const digits = 6;
const pendingMinutes = 30;
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Uint8Array) {
  let bits = 0, value = 0, out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
    value &= (1 << bits) - 1;
  }
  if (bits) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string) {
  const bytes: number[] = [];
  let bits = 0, value = 0;
  for (const char of text.replace(/[\s=-]/g, '').toUpperCase()) {
    const index = alphabet.indexOf(char);
    if (index < 0) throw new Error('Base32 inválido.');
    value = (value << 5) | index; bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; value &= (1 << bits) - 1; }
  }
  return Buffer.from(bytes);
}

/** HOTP (RFC 4226) com truncamento dinâmico; `length` 6 para o app, 8 para os vetores da RFC 6238. */
export function hotp(key: Uint8Array, counter: number, length = digits) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', key).update(message).digest();
  const offset = mac[19] & 15;
  const code = ((mac[offset] & 0x7f) << 24 | mac[offset + 1] << 16 | mac[offset + 2] << 8 | mac[offset + 3]) % 10 ** length;
  return String(code).padStart(length, '0');
}

export function boxOf(db: Pick<Database, 'secrets'>): SecretBox {
  if (!db.secrets) throw new SecretKeyError('Cofre de segredos do servidor indisponível.');
  return db.secrets;
}

export const totpStep = (nowMs: number) => Math.floor(nowMs / 1000 / stepSeconds);
export const totpCode = (secret: string, nowMs = Date.now()) => hotp(base32Decode(secret), totpStep(nowMs));

/** Passo aceito (janela ±1) maior que o último usado (anti-replay), ou null. Compara os três candidatos em tempo constante. */
export function verifyTotp(secret: string, input: string, nowMs: number, lastStep: number) {
  if (!/^\d{6}$/.test(input)) return null;
  const key = base32Decode(secret);
  const typed = Buffer.from(input);
  const current = totpStep(nowMs);
  let accepted: number | null = null;
  for (const step of [current - 1, current, current + 1]) {
    const expected = Buffer.from(hotp(key, step));
    if (timingSafeEqual(expected, typed) && step > lastStep && (accepted === null || step > accepted)) accepted = step;
  }
  return accepted;
}

export function newSecret() { return base32Encode(randomBytes(20)); }
export const groupSecret = (secret: string) => secret.match(/.{1,4}/g)?.join(' ') ?? secret;
export function otpauthUri(secret: string, username: string) {
  const label = encodeURIComponent('TalkByte') + ':' + encodeURIComponent(username);
  return `otpauth://totp/${label}?secret=${secret}&issuer=TalkByte&algorithm=SHA1&digits=${digits}&period=${stepSeconds}`;
}

const recoveryHash = (salt: string, code: string) => createHash('sha256').update(`${salt}:${code}`).digest('hex');
export const normalizeRecovery = (input: string) => input.replace(/[\s-]/g, '').toUpperCase();
// 16 caracteres (80 bits). Os de 10 (50 bits), de antes, continuam valendo até a pessoa gerar novos.
export const isRecoveryShape = (input: string) => /^(?:[A-Z2-7]{10}|[A-Z2-7]{16})$/.test(normalizeRecovery(input));
export const displayRecovery = (code: string) => code.match(/.{1,4}/g)!.join('-');
export const recoveryBits = 80;

// Substitui todos os códigos da conta. Chamado dentro da transação, já com a trava consultiva da conta.
async function issueRecoveryCodes(tx: Queryable, account: string) {
  const codes = Array.from({ length: recoveryCodeCount }, () => base32Encode(randomBytes(recoveryBits / 8)));
  await tx.query('DELETE FROM account_recovery_code WHERE account_id = $1', [account]);
  for (const item of codes) {
    const salt = randomBytes(16).toString('hex');
    await tx.query('INSERT INTO account_recovery_code (account_id, salt, hash, bits) VALUES ($1,$2,$3,$4)', [account, salt, recoveryHash(salt, item), recoveryBits]);
  }
  return codes.map(displayRecovery);
}

/** Dentro da transação do chamador (troca de senha, desativação da 2FA): apaga dispositivos lembrados e desafios de login pendentes. */
export async function revokeLoginTrust(tx: Queryable, account: string) {
  await tx.query('DELETE FROM account_trusted_device WHERE account_id = $1', [account]);
  await tx.query('DELETE FROM account_login_challenge WHERE account_id = $1', [account]);
}

export type Factor = 'ok' | 'bad' | 'limited' | 'off';

// Dentro da transação do chamador, DEPOIS de travar a sessão. Erra sem lançar: a transação confirma e a tentativa errada fica
// registrada (5 por 15 min por conta, sob trava consultiva da conta, valem para TOTP e recuperação juntos).
export async function checkFactor(box: SecretBox, tx: Queryable, account: string, input: string, mode: 'enabled' | 'pending' = 'enabled', nowMs = Date.now()): Promise<Factor> {
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.account.2fa'), hashtext($1))", [account]);
  const { rows: [row] } = await tx.query<{ secret: string; last_step: string; enabled: boolean; fresh: boolean }>(`
    SELECT secret, last_step::text, enabled_at IS NOT NULL AS enabled,
      created_at > clock_timestamp() - make_interval(mins => $2::int) AS fresh
    FROM account_totp WHERE account_id = $1 FOR UPDATE`, [account, pendingMinutes]);
  if (!row || (mode === 'enabled' ? !row.enabled : row.enabled || !row.fresh)) return 'off';
  await tx.query("DELETE FROM account_code_miss WHERE account_id = $1 AND at < clock_timestamp() - interval '1 day'", [account]);
  const { rows: [misses] } = await tx.query<{ n: number }>(`
    SELECT count(*)::int AS n FROM account_code_miss WHERE account_id = $1 AND kind = 'code' AND at > clock_timestamp() - make_interval(mins => $2::int)`,
  [account, missWindowMinutes]);
  if ((misses?.n ?? 0) >= missLimit) return 'limited';
  const typed = input.trim();
  const step = verifyTotp(box.open(row.secret, totpContext(account)), typed.replace(/\s/g, ''), nowMs, Number(row.last_step));
  if (step !== null) {
    await tx.query('UPDATE account_totp SET last_step = $2 WHERE account_id = $1', [account, step]);
    await tx.query("DELETE FROM account_code_miss WHERE account_id = $1 AND kind = 'code'", [account]);
    return 'ok';
  }
  if (mode === 'enabled' && isRecoveryShape(typed)) {
    const code = normalizeRecovery(typed);
    const { rows } = await tx.query<{ salt: string; hash: string }>(
      'SELECT salt, hash FROM account_recovery_code WHERE account_id = $1 AND used_at IS NULL ORDER BY hash FOR UPDATE', [account]);
    let match: string | undefined;
    for (const item of rows) {
      const expected = Buffer.from(item.hash, 'hex');
      if (timingSafeEqual(expected, Buffer.from(recoveryHash(item.salt, code), 'hex'))) match = item.hash;
    }
    if (match) {
      await tx.query('UPDATE account_recovery_code SET used_at = clock_timestamp() WHERE account_id = $1 AND hash = $2', [account, match]);
      await tx.query("DELETE FROM account_code_miss WHERE account_id = $1 AND kind = 'code'", [account]);
      return 'ok';
    }
  }
  await tx.query('INSERT INTO account_code_miss (account_id) VALUES ($1)', [account]);
  return 'bad';
}

export type TwoFactorState = {
  status: 'off' | 'pending' | 'on'; enabledAt?: Date; recoveryLeft: number; recoveryWeak?: boolean;
};

export async function twoFactorState(db: Queryable, account: string): Promise<TwoFactorState> {
  const { rows: [row] } = await db.query<{ enabled_at: Date | null; fresh: boolean; left: number; weak: boolean }>(`
    SELECT t.enabled_at, t.created_at > clock_timestamp() - make_interval(mins => $2::int) AS fresh,
      (SELECT count(*)::int FROM account_recovery_code c WHERE c.account_id = t.account_id AND c.used_at IS NULL) AS left,
      EXISTS (SELECT 1 FROM account_recovery_code w WHERE w.account_id = t.account_id AND w.used_at IS NULL AND w.bits < $3::int) AS weak
    FROM account_totp t WHERE t.account_id = $1`, [account, pendingMinutes, recoveryBits]);
  if (!row) return { status: 'off', recoveryLeft: 0 };
  if (!row.enabled_at) return { status: row.fresh ? 'pending' : 'off', recoveryLeft: 0 };
  return { status: 'on', enabledAt: row.enabled_at, recoveryLeft: row.left, recoveryWeak: row.weak };
}

export type StartResult = { ok: true; secret: string; uri: string } | { ok: false; reason: 'session' | 'enabled' };

// Inicia (ou recomeça) a ativação: guarda um segredo pendente; só vale depois de confirmado com um código.
export function startTwoFactor(db: Database, account: string, token: string, username: string): Promise<StartResult> {
  return db.transaction(async (tx): Promise<StartResult> => {
    if (!await lockSession(tx, account, hashToken(token))) return { ok: false, reason: 'session' };
    await refusePhone(tx, hashToken(token));
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.account.2fa'), hashtext($1))", [account]);
    const { rows: [current] } = await tx.query<{ enabled: boolean }>(
      'SELECT enabled_at IS NOT NULL AS enabled FROM account_totp WHERE account_id = $1 FOR UPDATE', [account]);
    if (current?.enabled) return { ok: false, reason: 'enabled' };
    const secret = newSecret();
    await tx.query(`INSERT INTO account_totp (account_id, secret) VALUES ($1, $2)
      ON CONFLICT (account_id) DO UPDATE SET secret = EXCLUDED.secret, created_at = clock_timestamp(), last_step = 0`, [account, boxOf(db).seal(secret, totpContext(account))]);
    return { ok: true, secret, uri: otpauthUri(secret, username) };
  }).catch(denyConflict<StartResult>({ ok: false, reason: 'session' }));
}

export type ConfirmResult = { ok: true; codes: string[] } | { ok: false; reason: 'session' | 'code' | 'limited' | 'none' };

export function confirmTwoFactor(db: Database, account: string, token: string, code: string, nowMs = Date.now()): Promise<ConfirmResult> {
  const box = boxOf(db);
  return db.transaction(async (tx): Promise<ConfirmResult> => {
    if (!await lockAccountSessions(tx, account, hashToken(token))) return { ok: false, reason: 'session' };
    await refusePhone(tx, hashToken(token));
    const factor = await checkFactor(box, tx, account, code, 'pending', nowMs);
    if (factor !== 'ok') return { ok: false, reason: factor === 'off' ? 'none' : factor === 'limited' ? 'limited' : 'code' };
    const codes = await issueRecoveryCodes(tx, account);
    await tx.query('UPDATE account_totp SET enabled_at = clock_timestamp() WHERE account_id = $1', [account]);
    await endOtherSessions(tx, account, hashToken(token));
    return { ok: true, codes };
  }).catch(denyConflict<ConfirmResult>({ ok: false, reason: 'session' }));
}

/** Novos códigos de recuperação sem desativar a verificação em duas etapas. Exige o código do aplicativo ou um de recuperação. */
export function regenerateRecovery(db: Database, account: string, token: string, code: string, nowMs = Date.now()): Promise<ConfirmResult> {
  const box = boxOf(db);
  return db.transaction(async (tx): Promise<ConfirmResult> => {
    if (!await lockSession(tx, account, hashToken(token))) return { ok: false, reason: 'session' };
    await refusePhone(tx, hashToken(token));
    const factor = await checkFactor(box, tx, account, code, 'enabled', nowMs);
    if (factor !== 'ok') return { ok: false, reason: factor === 'off' ? 'none' : factor === 'limited' ? 'limited' : 'code' };
    return { ok: true, codes: await issueRecoveryCodes(tx, account) };
  }).catch(denyConflict<ConfirmResult>({ ok: false, reason: 'session' }));
}

export type DisableResult = { ok: true } | { ok: false; reason: 'session' | 'code' | 'limited' | 'none' };

// A senha já foi conferida pelo chamador. Sempre exige o segundo fator (código do aplicativo, de recuperação ou a passkey).
export function disableTwoFactor(db: Database, account: string, token: string, code: string, nowMs = Date.now()): Promise<DisableResult> {
  const box = boxOf(db);
  return db.transaction(async (tx): Promise<DisableResult> => {
    if (!await lockAccountSessions(tx, account, hashToken(token))) return { ok: false, reason: 'session' };
    await refusePhone(tx, hashToken(token));
    const factor = await checkFactorOrStepUp(box, tx, account, hashToken(token), code, 'twofactor_disable', nowMs);
    if (factor !== 'ok') return { ok: false, reason: factor === 'limited' ? 'limited' : factor === 'off' ? 'none' : 'code' };
    await tx.query('DELETE FROM account_totp WHERE account_id = $1', [account]);
    await tx.query('DELETE FROM account_recovery_code WHERE account_id = $1', [account]);
    await tx.query('DELETE FROM account_code_miss WHERE account_id = $1', [account]);
    await revokeLoginTrust(tx, account);
    await endOtherSessions(tx, account, hashToken(token));
    return { ok: true };
  }).catch(denyConflict<DisableResult>({ ok: false, reason: 'session' }));
}

// ---- Senha: limite de erros no banco (vale entre processos) e troca de senha ------------------------------------------------

export type PasswordCheck = 'ok' | 'bad' | 'limited';

// Confere a senha atual com limite de 5 erros em 15 min por conta, contado em account_code_miss (kind 'password') sob trava
// consultiva da conta. A tentativa é registrada ANTES do cálculo, em transação curta, e apagada no acerto: o scrypt (lento e com
// fila) roda fora da transação, sem segurar conexão, e pedidos simultâneos não passam do limite.
export async function checkPassword(db: Database, account: string, password: string): Promise<PasswordCheck> {
  const attempt = await db.transaction(async tx => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.account.password'), hashtext($1))", [account]);
    await tx.query("DELETE FROM account_code_miss WHERE account_id = $1 AND at < clock_timestamp() - interval '1 day'", [account]);
    const { rows: [misses] } = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM account_code_miss
      WHERE account_id = $1 AND kind = 'password' AND at > clock_timestamp() - make_interval(mins => $2::int)`, [account, missWindowMinutes]);
    if ((misses?.n ?? 0) >= missLimit) return undefined;
    const { rows: [miss] } = await tx.query<{ id: string }>("INSERT INTO account_code_miss (account_id, kind) VALUES ($1, 'password') RETURNING id::text", [account]);
    const { rows: [row] } = await tx.query<{ password: string }>('SELECT password FROM account WHERE id = $1 AND removed_at IS NULL', [account]);
    return { miss: miss.id, stored: row?.password };
  });
  if (!attempt) return 'limited';
  let matches: boolean;
  try { matches = await verifyPassword(password, attempt.stored); } catch (error) {
    // Fila cheia não é erro de senha.
    await db.query('DELETE FROM account_code_miss WHERE id = $1::bigint', [attempt.miss]);
    throw error;
  }
  if (!matches) return 'bad';
  await db.query("DELETE FROM account_code_miss WHERE account_id = $1 AND kind = 'password'", [account]);
  return 'ok';
}

/** Segundo fator de uma ação sensível: o código digitado OU, com o campo vazio, a concessão de passkey da mesma sessão e finalidade (uso único). */
export async function checkFactorOrStepUp(box: SecretBox, tx: Queryable, account: string, sessionHash: string, code: string, purpose: StepUpPurpose | undefined, nowMs = Date.now()): Promise<Factor> {
  if (purpose && code.trim() === '' && await consumeStepUp(tx, account, sessionHash, purpose)) return 'ok';
  return checkFactor(box, tx, account, code, 'enabled', nowMs);
}

// Segundo fator exigido por ações que entregam dados pessoais (exportação). Sem 2FA ativa, passa. Com `purpose`, a passkey vale no lugar do código.
export function requireFactor(db: Database, account: string, token: string, code: string, nowMs = Date.now(), purpose?: StepUpPurpose): Promise<'ok' | 'bad' | 'limited' | 'session'> {
  const box = boxOf(db);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return 'session' as const;
    const factor = await checkFactorOrStepUp(box, tx, account, hashToken(token), code, purpose, nowMs);
    return factor === 'off' ? 'ok' as const : factor;
  }).catch(denyConflict('session' as const));
}

/** Acesso privilegiado (revogação emergencial): o código do aplicativo OU, com o campo vazio, a concessão de passkey da mesma sessão e finalidade.
 *  Diferente de requireFactor, conta sem 2FA NÃO passa: precisa da passkey (o código nunca é dispensado). */
export function requireStrongFactor(db: Database, account: string, token: string, code: string, nowMs: number, purpose: StepUpPurpose): Promise<'ok' | 'bad' | 'limited' | 'session'> {
  const box = boxOf(db);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return 'session' as const;
    const factor = await checkFactorOrStepUp(box, tx, account, hashToken(token), code, purpose, nowMs);
    return factor === 'off' ? 'bad' as const : factor;
  }).catch(denyConflict('session' as const));
}

export const minPasswordLength = 12;
export const maxPasswordLength = 128;
export type ChangeResult = { ok: true; revoked: number; deletionDue: Date | null; devices: { id: string; jobs: string[] }[]; passkeysRemoved: number; passkeysLeft: number }
  | { ok: false; reason: 'session' | 'code' | 'limited' };

// A senha atual já foi conferida pelo chamador. Com 2FA ativa, exige o segundo fator. Na mesma transação revoga tudo o que dá acesso à
// conta (revocation.ts), os avisos push e os convites de administrador pendentes criados por ela. A sessão atual fica; passkeys só saem
// se a pessoa marcar. Não mexe no agendamento de exclusão. Trava as sessões na mesma ordem da exclusão (token_hash).
export function changePassword(db: Database, account: string, token: string, newPassword: string, code: string, nowMs = Date.now(),
  options: { removePasskeys?: boolean } = {}): Promise<ChangeResult> {
  const box = boxOf(db);
  return hashPassword(newPassword).then(hash => db.transaction(async (tx): Promise<ChangeResult> => {
    const own = hashToken(token);
    if (!await lockAccountSessions(tx, account, own)) return { ok: false, reason: 'session' };
    await refusePhone(tx, own);
    const { rows: [fa] } = await tx.query('SELECT 1 FROM account_totp WHERE account_id = $1 AND enabled_at IS NOT NULL', [account]);
    if (fa) {
      const factor = await checkFactorOrStepUp(box, tx, account, own, code, 'password', nowMs);
      if (factor === 'bad' || factor === 'limited') return { ok: false, reason: factor === 'bad' ? 'code' : 'limited' };
    }
    const { rows: [row] } = await tx.query<{ due: Date | null }>(
      'UPDATE account SET password = $2 WHERE id = $1 AND removed_at IS NULL RETURNING deletion_due_at AS due', [account, hash]);
    if (!row) return { ok: false, reason: 'session' };
    const revoked = await revokeCredentials(tx, { account, keep: own, passkeys: Boolean(options.removePasskeys) });
    await tx.query('DELETE FROM push_subscription WHERE account_id = $1', [account]);
    await tx.query(`UPDATE invitation SET revoked_at = clock_timestamp()
      WHERE creator_id = $1 AND role = 'administrator' AND used_at IS NULL AND revoked_at IS NULL`, [account]);
    const { rows: [left] } = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM account_passkey WHERE account_id = $1', [account]);
    return { ok: true, revoked: revoked.sessions, deletionDue: row.due, devices: revoked.devices, passkeysRemoved: revoked.passkeys, passkeysLeft: left?.n ?? 0 };
  })).catch(denyConflict<ChangeResult>({ ok: false, reason: 'session' })).catch(error => {
    if (error && typeof error === 'object' && 'code' in error && error.code === '40001') return { ok: false as const, reason: 'session' as const };
    throw error;
  });
}
