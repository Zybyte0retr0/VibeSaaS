import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { accessLockError, denyConflict, lockAccountSessions, lockSession, refusePhone } from './access-lock.ts';
import { createSession, hashPassword, hashToken } from './auth.ts';
import { recordAuditStrict } from './audit.ts';
import type { Database, Queryable } from './database.ts';
import { normalizeUsername } from './identity.ts';
import { loginKey } from './login-limit.ts';
import { revokeCredentials } from './revocation.ts';
import { raiseAlert } from './security-alerts.ts';
import { boxOf, checkFactor } from './two-factor.ts';

// Recuperação de conta sem e-mail. Três caminhos, um só de uso (recoverAccount):
//  - chave de recuperação da pessoa: gerada no cadastro (mostrada uma vez), criada ou trocada em Configurações;
//  - nova chave pedida sem a antiga: passa a valer 7 dias depois, com aviso em todas as sessões e cancelamento por elas;
//  - código do responsável do servidor (scripts/recovery-code.mjs), para conta sem chave: passa a valer depois de uma espera, com o mesmo aviso.
// Criar ou trocar na hora só com a chave antiga, ou pela própria sessão que gerou uma chave ainda não confirmada ("guardei").
// Ordem de travas: sessões (FOR SHARE da própria; no uso, todas FOR UPDATE) -> taxa da 2FA -> trava consultiva 'talkbyte.account.recovery' -> linhas.

export const keyWaitDays = 7;
export const operatorWaitHours = 72;
export const operatorValidHours = 48;
export const minOperatorWaitHours = 24;
const length = 28; // 28 caracteres de 5 bits: 140 bits
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford: sem I, L, O e U
const shape = /^[0-9A-HJKMNP-TV-Z]{28}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const displayKey = (key: string) => key.match(/.{1,4}/g)!.join('-');
export const normalizeKey = (input: string) => input.replace(/[\s-]/g, '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');
export const isKeyShape = (input: string) => shape.test(normalizeKey(input));
const newKey = () => Array.from(randomBytes(length), byte => alphabet[byte & 31]).join('');
const digest = (salt: string, key: string) => createHash('sha256').update(`talkbyte.recovery:${salt}:${key}`).digest('hex');
type Secret = { salt: string; key_hash: string };
const matches = (row: Secret, key: string) => timingSafeEqual(Buffer.from(row.key_hash, 'hex'), Buffer.from(digest(row.salt, key), 'hex'));

function sealed() {
  const key = newKey(), salt = randomBytes(16).toString('hex');
  return { key, salt, hash: digest(salt, key), id: randomUUID() };
}

const lockRecovery = (tx: Queryable, account: string) =>
  tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.account.recovery'), hashtext($1))", [account]);

// Uma troca cuja espera terminou vira a chave em vigor. Só com a trava consultiva da conta.
async function promote(tx: Queryable, account: string) {
  const { rows: [due] } = await tx.query<Secret & { id: string }>(
    "SELECT id::text, salt, key_hash FROM account_recovery_pending WHERE account_id = $1 AND kind = 'key' AND ready_at <= clock_timestamp()", [account]);
  if (!due) return;
  await tx.query('DELETE FROM account_recovery_key WHERE account_id = $1', [account]);
  // Identificador novo para a chave: o do pedido vai para o registro de exclusões quando o pedido é apagado.
  await tx.query('INSERT INTO account_recovery_key (account_id, salt, key_hash, confirmed_at) VALUES ($1,$2,$3,clock_timestamp())', [account, due.salt, due.key_hash]);
  await tx.query('DELETE FROM account_recovery_pending WHERE id = $1::uuid', [due.id]);
}

export type RecoveryState = {
  key?: { created: Date; confirmed: boolean; own: boolean };
  pendingKey?: Date; operator?: { ready: Date; expires: Date };
};

export async function recoveryState(db: Database, account: string, token: string): Promise<RecoveryState> {
  return db.transaction(async tx => {
    await lockRecovery(tx, account);
    await promote(tx, account);
    const { rows: [key] } = await tx.query<{ created_at: Date; confirmed: boolean; own: boolean | null }>(`
      SELECT created_at, confirmed_at IS NOT NULL AS confirmed, family = (SELECT family FROM session WHERE token_hash = $2) AS own
      FROM account_recovery_key WHERE account_id = $1`, [account, hashToken(token)]);
    const { rows } = await tx.query<{ kind: 'key' | 'operator'; ready_at: Date; expires_at: Date }>(`
      SELECT kind, ready_at, expires_at FROM account_recovery_pending WHERE account_id = $1 AND (expires_at IS NULL OR expires_at > clock_timestamp())`, [account]);
    const operator = rows.find(row => row.kind === 'operator');
    return {
      key: key ? { created: key.created_at, confirmed: key.confirmed, own: Boolean(key.own) } : undefined,
      pendingKey: rows.find(row => row.kind === 'key')?.ready_at,
      operator: operator ? { ready: operator.ready_at, expires: operator.expires_at } : undefined
    };
  });
}

async function insertKey(tx: Queryable, account: string, token: string, item: ReturnType<typeof sealed>) {
  await tx.query('DELETE FROM account_recovery_key WHERE account_id = $1', [account]);
  await tx.query(`INSERT INTO account_recovery_key (id, account_id, salt, key_hash, family)
    VALUES ($1::uuid,$2,$3,$4,(SELECT family FROM session WHERE token_hash = $5))`, [item.id, account, item.salt, item.hash, hashToken(token)]);
}

export type Shown = { id: string; key: string; ready?: Date };

/** Chave do cadastro: só quando a conta ainda não tem nenhuma. */
export function issueFirstKey(db: Database, account: string, token: string): Promise<Shown | undefined> {
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return undefined;
    await lockRecovery(tx, account);
    const { rows } = await tx.query('SELECT 1 FROM account_recovery_key WHERE account_id = $1', [account]);
    if (rows.length) return undefined;
    const item = sealed();
    await insertKey(tx, account, token, item);
    return { id: item.id, key: displayKey(item.key) };
  }).catch(denyConflict<Shown | undefined>(undefined));
}

export type CreateResult = { ok: true; shown: Shown } | { ok: false; reason: 'session' | 'code' | 'limited' | 'old' | 'pending' };

// A senha já foi conferida pelo chamador. Com 2FA ativa exige o código do aplicativo ou de recuperação.
export function createRecoveryKey(db: Database, account: string, token: string, input: { code?: string; oldKey?: string }, nowMs = Date.now()): Promise<CreateResult> {
  return db.transaction(async (tx): Promise<CreateResult> => {
    const own = hashToken(token);
    if (!await lockSession(tx, account, own)) return { ok: false, reason: 'session' };
    await refusePhone(tx, own);
    const { rows: [totp] } = await tx.query('SELECT 1 FROM account_totp WHERE account_id = $1 AND enabled_at IS NOT NULL', [account]);
    if (totp) {
      const factor = await checkFactor(boxOf(db), tx, account, input.code ?? '', 'enabled', nowMs);
      if (factor === 'bad' || factor === 'limited') return { ok: false, reason: factor === 'bad' ? 'code' : 'limited' };
    }
    await lockRecovery(tx, account);
    await promote(tx, account);
    const { rows: [current] } = await tx.query<Secret & { own_unconfirmed: boolean | null }>(`
      SELECT salt, key_hash, confirmed_at IS NULL AND family = (SELECT family FROM session WHERE token_hash = $2) AS own_unconfirmed
      FROM account_recovery_key WHERE account_id = $1`, [account, own]);
    const old = (input.oldKey ?? '').trim();
    if (old && !(current && matches(current, normalizeKey(old)))) return { ok: false, reason: 'old' };
    const item = sealed();
    if (old || current?.own_unconfirmed) {
      await insertKey(tx, account, token, item);
      await tx.query("DELETE FROM account_recovery_pending WHERE account_id = $1 AND kind = 'key'", [account]);
      await raiseAlert(tx, account, 'recovery_key_created', null);
      await recordAuditStrict(tx, { action: 'recovery.key_create', actor: account, targetKind: 'account', targetRef: account });
      return { ok: true, shown: { id: item.id, key: displayKey(item.key) } };
    }
    // Sem a chave antiga: espera, para o dono (se não for quem está pedindo) ver o aviso e cancelar. Um pedido por vez.
    const { rows: [pending] } = await tx.query<{ ready_at: Date }>(`
      INSERT INTO account_recovery_pending (id, account_id, kind, salt, key_hash, ready_at)
      VALUES ($1::uuid,$2,'key',$3,$4,clock_timestamp() + make_interval(days => $5::int))
      ON CONFLICT (account_id, kind) DO NOTHING RETURNING ready_at`, [item.id, account, item.salt, item.hash, keyWaitDays]);
    if (!pending) return { ok: false, reason: 'pending' };
    await raiseAlert(tx, account, 'recovery_key_requested', null);
    await recordAuditStrict(tx, { action: 'recovery.key_request', actor: account, targetKind: 'account', targetRef: account });
    return { ok: true, shown: { id: item.id, key: displayKey(item.key), ready: pending.ready_at } };
  }).catch(denyConflict<CreateResult>({ ok: false, reason: 'session' }));
}

export function confirmRecoveryKey(db: Database, account: string, token: string, id: string): Promise<boolean> {
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return false;
    if (uuid.test(id)) await tx.query('UPDATE account_recovery_key SET confirmed_at = COALESCE(confirmed_at, clock_timestamp()) WHERE account_id = $1 AND id = $2::uuid', [account, id]);
    return true;
  }).catch(denyConflict(false));
}

/** Cancela o que está em espera. Só preserva o estado atual, por isso vale para qualquer sessão da conta; "Não fui eu" também encerra as outras. */
export function cancelRecovery(db: Database, account: string, token: string, notMe: boolean): Promise<{ cancelled: number; revoked: number } | undefined> {
  return db.transaction(async tx => {
    const own = hashToken(token);
    // Para encerrar as outras, todas as sessões da conta são travadas antes de qualquer outra trava (sem subir de FOR SHARE).
    if (!await (notMe ? lockAccountSessions : lockSession)(tx, account, own)) return undefined;
    await lockRecovery(tx, account);
    const gone = await tx.query(`DELETE FROM account_recovery_pending WHERE account_id = $1 AND (kind = 'operator' OR ready_at > clock_timestamp()) RETURNING id`, [account]);
    let revoked = 0;
    if (notMe) {
      const ended = await tx.query(`DELETE FROM session WHERE account_id = $1 AND family IS DISTINCT FROM (SELECT family FROM session WHERE token_hash = $2)
        RETURNING pg_notify('talkbyte_access', scope_version::text)`, [account, own]);
      revoked = ended.rows.length;
      await tx.query('DELETE FROM account_trusted_device WHERE account_id = $1', [account]);
      await tx.query('DELETE FROM account_login_challenge WHERE account_id = $1', [account]);
    }
    if (gone.rows.length) await recordAuditStrict(tx, { action: 'recovery.cancel', actor: account, targetKind: 'account', targetRef: account });
    return { cancelled: gone.rows.length, revoked };
  }).catch(denyConflict<{ cancelled: number; revoked: number } | undefined>(undefined));
}

export type RecoverResult =
  | { ok: true; account: string; session: string; shown: Shown; devices: { id: string; jobs: string[] }[] }
  | { ok: false; account?: string };

const nobody = '00000000-0000-0000-0000-000000000000';
const decoy = { salt: '0'.repeat(32), key_hash: '0'.repeat(64) };

/** Entrada: e-mail ou usuário, chave (ou código do responsável) e a senha nova, já validada pelas regras do cadastro.
 *  Conta inexistente, conta sem chave e chave errada fazem as mesmas consultas e o mesmo scrypt, e devolvem a mesma recusa. */
export async function recoverAccount(db: Database, identifier: string, secret: string, password: string): Promise<RecoverResult> {
  const hash = await hashPassword(password);
  const typed = normalizeKey(secret);
  const text = identifier.trim();
  const { rows: [found] } = await db.query<{ id: string; email: string }>(
    'SELECT id::text, email FROM account WHERE (email = $1 OR username = $2) AND removed_at IS NULL LIMIT 1',
    [text.toLowerCase(), normalizeUsername(text) ?? '']);
  const account = found?.id ?? nobody;
  return db.transaction(async (tx): Promise<RecoverResult> => {
    // Todas as sessões antes de qualquer outra trava (a ordem da troca de senha e da exclusão).
    await tx.query('SELECT token_hash FROM session WHERE account_id = $1 ORDER BY token_hash FOR UPDATE', [account]).catch(accessLockError);
    await lockRecovery(tx, account);
    await promote(tx, account);
    const { rows: [key] } = await tx.query<Secret>('SELECT salt, key_hash FROM account_recovery_key WHERE account_id = $1 FOR UPDATE', [account]);
    const { rows: [code] } = await tx.query<Secret>(`SELECT salt, key_hash FROM account_recovery_pending
      WHERE account_id = $1 AND kind = 'operator' AND ready_at <= clock_timestamp() AND expires_at > clock_timestamp() FOR UPDATE`, [account]);
    // As duas comparações sempre acontecem.
    const byKey = matches(key ?? decoy, typed), byCode = matches(code ?? decoy, typed);
    const operator = !(key && byKey) && Boolean(code && byCode);
    if (!found || !isKeyShape(secret) || !((key && byKey) || (code && byCode))) return { ok: false, account: found?.id };
    const changed = await tx.query('UPDATE account SET password = $2 WHERE id = $1 AND removed_at IS NULL RETURNING id', [account, hash]);
    if (!changed.rows.length) return { ok: false, account };
    const revoked = await revokeCredentials(tx, { account, passkeys: true });
    for (const sql of [
      'DELETE FROM account_totp WHERE account_id = $1', 'DELETE FROM account_recovery_code WHERE account_id = $1',
      'DELETE FROM account_code_miss WHERE account_id = $1', 'DELETE FROM push_subscription WHERE account_id = $1',
      'DELETE FROM account_recovery_key WHERE account_id = $1', 'DELETE FROM account_recovery_pending WHERE account_id = $1',
      `UPDATE invitation SET revoked_at = clock_timestamp() WHERE creator_id = $1 AND role = 'administrator' AND used_at IS NULL AND revoked_at IS NULL`
    ]) await tx.query(sql, [account]);
    await tx.query('DELETE FROM login_miss WHERE key_hash = $1', [loginKey(found.email)]);
    // Sessão nova sem fator forte: funções privilegiadas seguem bloqueadas até um segundo fator novo (privileged.ts).
    const session = await createSession(tx, account, 'password');
    const item = sealed();
    await insertKey(tx, account, session, item);
    await raiseAlert(tx, account, 'recovery_used', operator ? 'código do responsável do servidor' : 'chave de recuperação');
    await recordAuditStrict(tx, { action: operator ? 'recovery.operator_used' : 'recovery.used', actor: account, targetKind: 'account', targetRef: account });
    return { ok: true, account, session, shown: { id: item.id, key: displayKey(item.key) }, devices: revoked.devices };
  }).catch(denyConflict<RecoverResult>({ ok: false }));
}

export const operatorReasons = {
  'senha-esquecida': 'forgot_password', '2fa-de-terceiro': 'unknown_twofactor', 'aparelho-perdido': 'lost_device', outro: 'other'
} as const;
export type OperatorReason = keyof typeof operatorReasons;

export class OperatorError extends Error {}

/** Só pela linha de comando, na máquina do servidor (scripts/recovery-code.mjs). Nunca há rota web. */
export async function issueOperatorCode(db: Database, input: { account: string; reason: string; waitHours?: number; validHours?: number }) {
  const account = input.account.trim().toLowerCase();
  const wait = input.waitHours ?? operatorWaitHours, valid = input.validHours ?? operatorValidHours;
  if (!uuid.test(account)) throw new OperatorError('Id de conta inválido (use o id inteiro).');
  if (!Object.hasOwn(operatorReasons, input.reason)) throw new OperatorError(`Motivo inválido. Use um de: ${Object.keys(operatorReasons).join(', ')}.`);
  if (!Number.isInteger(wait) || wait < minOperatorWaitHours || wait > 720) throw new OperatorError(`A espera precisa ser de ${minOperatorWaitHours} a 720 horas.`);
  if (!Number.isInteger(valid) || valid < 1 || valid > 168) throw new OperatorError('A validade precisa ser de 1 a 168 horas.');
  const item = sealed();
  return db.transaction(async tx => {
    await lockRecovery(tx, account);
    if (!(await tx.query('SELECT 1 FROM account WHERE id = $1 AND removed_at IS NULL FOR SHARE', [account])).rows.length) throw new OperatorError('Conta não encontrada.');
    await promote(tx, account);
    if ((await tx.query('SELECT 1 FROM account_recovery_key WHERE account_id = $1 AND confirmed_at IS NOT NULL', [account])).rows.length) {
      throw new OperatorError('Esta conta tem chave de recuperação confirmada: a pessoa deve usá-la em "Perdi o acesso".');
    }
    await tx.query("DELETE FROM account_recovery_pending WHERE account_id = $1 AND kind = 'operator'", [account]);
    const { rows: [row] } = await tx.query<{ ready_at: Date; expires_at: Date }>(`
      INSERT INTO account_recovery_pending (id, account_id, kind, salt, key_hash, ready_at, expires_at)
      VALUES ($1::uuid,$2,'operator',$3,$4,clock_timestamp() + make_interval(hours => $5::int), clock_timestamp() + make_interval(hours => $5::int + $6::int))
      RETURNING ready_at, expires_at`, [item.id, account, item.salt, item.hash, wait, valid]);
    await raiseAlert(tx, account, 'recovery_operator_code', null);
    await recordAuditStrict(tx, { action: `recovery_operator.${operatorReasons[input.reason as OperatorReason]}`, targetKind: 'account', targetRef: account });
    return { code: displayKey(item.key), ready: row.ready_at, expires: row.expires_at };
  });
}
