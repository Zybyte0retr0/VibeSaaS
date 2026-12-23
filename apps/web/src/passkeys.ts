import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { accessLockError, denyConflict, endOtherSessions, lockAccountSessions, lockSession, refusePhone } from './access-lock.ts';
import { createSession, hashToken } from './auth.ts';
import type { Database, Queryable } from './database.ts';
import { challengeAttempts, deviceLabel } from './login.ts';
import { stepUpMinutes, type StepUpPurpose } from './stepup.ts';
import { counterRegressed, fromB64u, toB64u, verifyAssertion, verifyRegistration, WebAuthnError, algorithms, type StoredKey } from './webauthn.ts';

// Passkeys (WebAuthn) como alternativa à senha + 2FA e como segundo passo do login. Ver webauthn.ts (formato) e docs/PRIVACY.md.
// Regras: o desafio tem 32 bytes aleatórios, vale 5 minutos e é de USO ÚNICO (consumido antes da verificação, mesmo que ela falhe).
// A verificação do usuário (PIN, biometria) é obrigatória em tudo: uma passkey assim vale como senha mais segundo fator.
// Trocar a senha NÃO apaga passkeys sozinho: a passkey não deriva da senha e quem sabe só a senha não a possui. O que a apaga: removê-la
// aqui, marcar a opção na troca de senha, excluir a conta ou a revogação emergencial com a opção de passkeys.
// Criar ou remover uma passkey encerra as outras sessões da conta.
// Ordem de travas: sessão (FOR SHARE, ou todas as da conta FOR UPDATE) -> trava consultiva da conta ('talkbyte.account.passkey') -> linhas. No login sem sessão:
// desafio de login pendente (FOR UPDATE, quando existe) -> linha da passkey (FOR UPDATE).

export const maxPasskeys = 10;
export const challengeMinutes = 5;
const credentialShape = /^[A-Za-z0-9_-]{22,1400}$/;
const tokenShape = /^[\w-]{43}$/;

export type Support = { available: true; rpId: string; origin: string } | { available: false; reason: string };

/** rpId = nome do host da origem. WebAuthn não aceita endereço IP como rpId (o app desktop usa 127.0.0.1:porta), então lá a opção fica desativada. */
export function passkeySupport(origin: string, desktop: boolean): Support {
  if (desktop) return { available: false, reason: 'Passkeys ainda não funcionam no aplicativo desktop. Entre com a senha e, se ligar a verificação em duas etapas, com o código do aplicativo autenticador. Passkeys valem no TalkByte aberto pelo navegador, com as contas daquele servidor.' };
  let url: URL;
  try { url = new URL(origin); } catch { return { available: false, reason: 'Origem do servidor inválida.' }; }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return { available: false, reason: 'Passkeys não funcionam em endereço IP. Use http://localhost ou um endereço https com nome.' };
  if (url.protocol !== 'https:' && host !== 'localhost') return { available: false, reason: 'Passkeys exigem https (ou http://localhost).' };
  return { available: true, rpId: host, origin: url.origin };
}

export const userHandle = (account: string) => createHash('sha256').update(`talkbyte.passkey.user:${account}`).digest();
const lockAccount = (tx: Queryable, account: string) => tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.account.passkey'), hashtext($1))", [account]);

// ---- Desafios ------------------------------------------------------------------------------------------------------------
type Purpose = 'register' | 'login' | 'second' | 'stepup';

async function issue(tx: Queryable, purpose: Purpose, account: string | null, session: string | null) {
  const challenge = randomBytes(32).toString('base64url');
  await tx.query(`DELETE FROM account_passkey_challenge WHERE token_hash IN (SELECT token_hash FROM account_passkey_challenge
    WHERE expires_at < clock_timestamp() ORDER BY expires_at LIMIT 20 FOR UPDATE SKIP LOCKED)`);
  await tx.query(`INSERT INTO account_passkey_challenge (token_hash, purpose, account_id, session_hash, expires_at)
    VALUES ($1, $2, $3, $4, clock_timestamp() + make_interval(mins => $5::int))`, [hashToken(challenge), purpose, account, session, challengeMinutes]);
  return challenge;
}

type Consumed = { account_id: string | null; session_hash: string | null };
/** Uso único: apaga e devolve a linha, ou nada se não existir, for de outra finalidade ou tiver vencido. */
async function consume(db: Queryable, challenge: string, purpose: Purpose): Promise<Consumed | undefined> {
  if (!tokenShape.test(challenge)) return undefined;
  const { rows } = await db.query<Consumed & { live: boolean }>(`DELETE FROM account_passkey_challenge WHERE token_hash = $1 AND purpose = $2
    RETURNING account_id::text, session_hash, expires_at > clock_timestamp() AS live`, [hashToken(challenge), purpose]);
  return rows[0]?.live ? rows[0] : undefined;
}

/** O desafio que o navegador devolveu dentro do clientDataJSON (a assinatura o cobre). */
function challengeOf(clientDataJSON: unknown): string {
  try {
    const raw = fromB64u(clientDataJSON);
    const data = JSON.parse(raw.toString('utf8')) as { challenge?: unknown };
    return typeof data.challenge === 'string' ? data.challenge : '';
  } catch { return ''; }
}

// ---- Listagem ------------------------------------------------------------------------------------------------------------
export type Passkey = { id: string; label: string; created: Date; lastUsed: Date | null; backedUp: boolean };

export async function listPasskeys(db: Queryable, account: string): Promise<Passkey[]> {
  const { rows } = await db.query<{ id: string; label: string; created_at: Date; last_used_at: Date | null; backed_up: boolean }>(
    'SELECT id, label, created_at, last_used_at, backed_up FROM account_passkey WHERE account_id = $1 ORDER BY created_at, id LIMIT $2', [account, maxPasskeys]);
  return rows.map(row => ({ id: row.id, label: row.label, created: row.created_at, lastUsed: row.last_used_at, backedUp: row.backed_up }));
}

export async function hasPasskey(db: Queryable, account: string) {
  const { rows } = await db.query('SELECT 1 FROM account_passkey WHERE account_id = $1 LIMIT 1', [account]);
  return rows.length === 1;
}

// Controles C0/C1, espaços de largura zero, marcas bidirecionais e BOM.
const unsafeLabel = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2066-\\u2069\\ufeff]', 'g');
export const cleanLabel = (value: unknown, fallback: string) => {
  const text = typeof value === 'string' ? value.normalize('NFC').replace(unsafeLabel, '').replace(/\s+/g, ' ').trim() : '';
  return text.length >= 1 && text.length <= 40 ? text : fallback;
};

// ---- Registro ------------------------------------------------------------------------------------------------------------
export type RegisterOptions = { challenge: string; rp: { name: string; id: string }; user: { id: string; name: string; displayName: string };
  pubKeyCredParams: { type: 'public-key'; alg: number }[]; timeout: number; attestation: 'none';
  authenticatorSelection: { residentKey: 'required'; requireResidentKey: true; userVerification: 'required' };
  excludeCredentials: { type: 'public-key'; id: string }[] };

export function registrationOptions(db: Database, account: string, token: string, support: Extract<Support, { available: true }>, names: { username: string; name: string }):
  Promise<RegisterOptions | { error: 'session' | 'limit' }> {
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return { error: 'session' as const };
    await refusePhone(tx, hashToken(token));
    await lockAccount(tx, account);
    const { rows: existing } = await tx.query<{ credential_id: string }>('SELECT credential_id FROM account_passkey WHERE account_id = $1 ORDER BY created_at, id', [account]);
    if (existing.length >= maxPasskeys) return { error: 'limit' as const };
    await tx.query("DELETE FROM account_passkey_challenge WHERE account_id = $1 AND purpose = 'register'", [account]);
    const challenge = await issue(tx, 'register', account, hashToken(token));
    return {
      challenge, rp: { name: 'TalkByte', id: support.rpId },
      user: { id: toB64u(userHandle(account)), name: names.username || 'conta-talkbyte', displayName: names.name || names.username || 'Conta TalkByte' },
      pubKeyCredParams: [{ type: 'public-key' as const, alg: algorithms.es256 }, { type: 'public-key' as const, alg: algorithms.rs256 }],
      timeout: 120_000, attestation: 'none' as const,
      authenticatorSelection: { residentKey: 'required' as const, requireResidentKey: true as const, userVerification: 'required' as const },
      excludeCredentials: existing.map(item => ({ type: 'public-key' as const, id: item.credential_id }))
    };
  }).catch(denyConflict({ error: 'session' as const }));
}

export type RegisterResult = { ok: true; id: string } | { ok: false; reason: 'session' | 'challenge' | 'invalid' | 'duplicate' | 'limit'; detail?: string };

export async function registerPasskey(db: Database, account: string, token: string, payload: { clientDataJSON?: unknown; attestationObject?: unknown; label?: unknown },
  support: Extract<Support, { available: true }>, userAgent: string | undefined): Promise<RegisterResult> {
  const challenge = challengeOf(payload.clientDataJSON);
  // O desafio é consumido ANTES de verificar e fora da transação: uma tentativa que falha não pode ser repetida com o mesmo desafio.
  const used = await consume(db, challenge, 'register');
  if (!used || used.account_id !== account || used.session_hash !== hashToken(token)) return { ok: false, reason: 'challenge' };
  let found: ReturnType<typeof verifyRegistration>;
  try {
    found = verifyRegistration({ clientDataJSON: String(payload.clientDataJSON), attestationObject: String(payload.attestationObject) },
      { challenge, origin: support.origin, rpId: support.rpId });
  } catch (error) {
    if (error instanceof WebAuthnError) return { ok: false, reason: 'invalid', detail: error.message };
    throw error;
  }
  const label = cleanLabel(payload.label, deviceLabel(userAgent));
  return db.transaction(async (tx): Promise<RegisterResult> => {
    if (!await lockAccountSessions(tx, account, hashToken(token))) return { ok: false, reason: 'session' };
    await refusePhone(tx, hashToken(token));
    await lockAccount(tx, account);
    const { rows: [count] } = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM account_passkey WHERE account_id = $1', [account]);
    if ((count?.n ?? 0) >= maxPasskeys) return { ok: false, reason: 'limit' };
    const { rows } = await tx.query<{ id: string }>(`INSERT INTO account_passkey (account_id, credential_id, public_key, alg, sign_count, label, backed_up)
      VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (credential_id) DO NOTHING RETURNING id`,
    [account, toB64u(found.credentialId), toB64u(found.key.spki), found.key.alg, found.signCount, label, found.backedUp]);
    if (!rows[0]) return { ok: false, reason: 'duplicate' };
    await endOtherSessions(tx, account, hashToken(token));
    return { ok: true, id: rows[0].id };
  }).catch(denyConflict<RegisterResult>({ ok: false, reason: 'session' }));
}

export function removePasskey(db: Database, account: string, token: string, id: string) {
  return db.transaction(async tx => {
    if (!await lockAccountSessions(tx, account, hashToken(token))) return { ok: false as const };
    await refusePhone(tx, hashToken(token));
    await lockAccount(tx, account);
    const { rows } = await tx.query('DELETE FROM account_passkey WHERE account_id = $1 AND id = $2::uuid RETURNING id', [account, id]);
    if (rows.length) await endOtherSessions(tx, account, hashToken(token));
    return { ok: true as const, removed: rows.length };
  }).catch(denyConflict({ ok: false as const }));
}

// ---- Login ---------------------------------------------------------------------------------------------------------------
export type LoginOptions = { challenge: string; rpId: string; timeout: number; userVerification: 'required'; allowCredentials: { type: 'public-key'; id: string }[] };

export function loginOptions(db: Database, support: Extract<Support, { available: true }>): Promise<LoginOptions> {
  return db.transaction(async tx => ({ challenge: await issue(tx, 'login', null, null), rpId: support.rpId, timeout: 120_000,
    userVerification: 'required' as const, allowCredentials: [] }));
}

/** Segundo passo: só as passkeys da conta do desafio de login pendente (cookie). */
export function secondOptions(db: Database, pendingToken: string, support: Extract<Support, { available: true }>): Promise<LoginOptions | undefined> {
  return db.transaction(async tx => {
    const { rows: [pending] } = await tx.query<{ account_id: string }>(`SELECT c.account_id::text FROM account_login_challenge c
      JOIN account a ON a.id = c.account_id AND a.removed_at IS NULL WHERE c.token_hash = $1 AND c.expires_at > clock_timestamp()`, [hashToken(pendingToken)]);
    if (!pending) return undefined;
    const { rows: keys } = await tx.query<{ credential_id: string }>('SELECT credential_id FROM account_passkey WHERE account_id = $1 ORDER BY created_at, id', [pending.account_id]);
    if (!keys.length) return undefined;
    await tx.query("DELETE FROM account_passkey_challenge WHERE account_id = $1 AND purpose = 'second'", [pending.account_id]);
    return { challenge: await issue(tx, 'second', pending.account_id, hashToken(pendingToken)), rpId: support.rpId, timeout: 120_000,
      userVerification: 'required' as const, allowCredentials: keys.map(item => ({ type: 'public-key' as const, id: item.credential_id })) };
  });
}

export type AssertionPayload = { id?: unknown; clientDataJSON?: unknown; authenticatorData?: unknown; signature?: unknown; userHandle?: unknown };
export type LoginResult =
  | { ok: true; session: string; account: string; passkey: string }
  | { ok: false; reason: 'challenge' | 'unknown' | 'invalid' | 'clone' | 'expired' | 'locked'; account?: string };

type Row = { id: string; account_id: string; public_key: string; alg: number; sign_count: string };
const keyOf = (row: Row): StoredKey => ({ alg: row.alg as StoredKey['alg'], spki: fromB64u(row.public_key, 2048) });

async function verifyFor(db: Queryable, payload: AssertionPayload, purpose: 'login' | 'second' | 'stepup', support: Extract<Support, { available: true }>, only?: string) {
  const challenge = challengeOf(payload.clientDataJSON);
  const used = await consume(db, challenge, purpose);
  if (!used) return { ok: false as const, reason: 'challenge' as const };
  if (only !== undefined && used.account_id !== only) return { ok: false as const, reason: 'challenge' as const };
  const id = typeof payload.id === 'string' && credentialShape.test(payload.id) ? payload.id : '';
  const { rows: [row] } = id ? await db.query<Row>(`SELECT p.id, p.account_id::text, p.public_key, p.alg, p.sign_count::text FROM account_passkey p
    JOIN account a ON a.id = p.account_id AND a.removed_at IS NULL WHERE p.credential_id = $1`, [id]) : { rows: [] as Row[] };
  if (!row) return { ok: false as const, reason: 'unknown' as const };
  if (used.account_id !== null && used.account_id !== row.account_id) return { ok: false as const, reason: 'unknown' as const, account: row.account_id };
  try {
    if (typeof payload.userHandle === 'string' && payload.userHandle !== '' && payload.userHandle !== toB64u(userHandle(row.account_id))) throw new WebAuthnError('Usuário não confere.');
    const result = verifyAssertion({ clientDataJSON: String(payload.clientDataJSON), authenticatorData: String(payload.authenticatorData), signature: String(payload.signature) },
      keyOf(row), { challenge, origin: support.origin, rpId: support.rpId });
    return { ok: true as const, row, signCount: result.signCount, pending: used.session_hash };
  } catch (error) {
    if (error instanceof WebAuthnError) return { ok: false as const, reason: 'invalid' as const, account: row.account_id };
    throw error;
  }
}

/** Atualiza o contador sob trava da linha; falso se o contador regrediu (possível clonagem): nesse caso nada é atualizado e não há sessão. */
async function advance(tx: Queryable, row: Row, received: number) {
  const { rows: [locked] } = await tx.query<{ sign_count: string }>(`SELECT sign_count::text FROM account_passkey WHERE id = $1 FOR UPDATE`, [row.id]);
  if (!locked) return false;
  if (counterRegressed(Number(locked.sign_count), received)) return false;
  await tx.query('UPDATE account_passkey SET sign_count = $2, last_used_at = clock_timestamp() WHERE id = $1', [row.id, received]);
  return true;
}

/** Login sem senha: a passkey identifica a conta e, com verificação do usuário, vale como senha e segundo fator (dispensa o código TOTP). */
export async function loginWithPasskey(db: Database, payload: AssertionPayload, support: Extract<Support, { available: true }>): Promise<LoginResult> {
  const checked = await verifyFor(db, payload, 'login', support);
  if (!checked.ok) return { ok: false, reason: checked.reason, account: 'account' in checked ? checked.account : undefined };
  return db.transaction(async (tx): Promise<LoginResult> => {
    if (!await advance(tx, checked.row, checked.signCount)) return { ok: false, reason: 'clone', account: checked.row.account_id };
    return { ok: true, session: await createSession(tx, checked.row.account_id, 'passkey'), account: checked.row.account_id, passkey: checked.row.id };
  });
}

/** Segundo passo do login (depois da senha): troca o desafio de login pendente por uma sessão. */
export async function completeWithPasskey(db: Database, pendingToken: string, payload: AssertionPayload, support: Extract<Support, { available: true }>): Promise<LoginResult> {
  const pendingHash = hashToken(pendingToken);
  const { rows: [pending] } = await db.query<{ account_id: string }>(`SELECT account_id::text FROM account_login_challenge WHERE token_hash = $1 AND expires_at > clock_timestamp()`, [pendingHash]);
  if (!pending) return { ok: false, reason: 'expired' };
  const checked = await verifyFor(db, payload, 'second', support, pending.account_id);
  if (!checked.ok || checked.pending !== pendingHash) {
    const reason = checked.ok ? 'challenge' as const : checked.reason;
    const locked = await db.transaction(async tx => {
      const { rows: [row] } = await tx.query<{ attempts: number }>('SELECT attempts FROM account_login_challenge WHERE token_hash = $1 FOR UPDATE', [pendingHash]);
      if (!row) return true;
      if (row.attempts + 1 >= challengeAttempts) { await tx.query('DELETE FROM account_login_challenge WHERE token_hash = $1', [pendingHash]); return true; }
      await tx.query('UPDATE account_login_challenge SET attempts = attempts + 1 WHERE token_hash = $1', [pendingHash]);
      return false;
    });
    return { ok: false, reason: locked ? 'locked' : reason, account: pending.account_id };
  }
  return db.transaction(async (tx): Promise<LoginResult> => {
    const { rows: [live] } = await tx.query(`SELECT 1 FROM account_login_challenge c JOIN account a ON a.id = c.account_id AND a.removed_at IS NULL
      WHERE c.token_hash = $1 AND c.expires_at > clock_timestamp() FOR UPDATE OF c`, [pendingHash]).catch(accessLockError);
    if (!live) return { ok: false, reason: 'expired' };
    if (!await advance(tx, checked.row, checked.signCount)) return { ok: false, reason: 'clone', account: checked.row.account_id };
    await tx.query('DELETE FROM account_login_challenge WHERE token_hash = $1', [pendingHash]);
    return { ok: true, session: await createSession(tx, checked.row.account_id, 'passkey'), account: checked.row.account_id, passkey: checked.row.id };
  }).catch(denyConflict<LoginResult>({ ok: false, reason: 'expired' }));
}

/** O desafio de login pendente (cookie) pertence a uma conta com passkeys? Decide se a segunda etapa mostra o botão. */
export async function pendingHasPasskey(db: Queryable, pendingToken: string) {
  const { rows } = await db.query(`SELECT 1 FROM account_login_challenge c JOIN account_passkey p ON p.account_id = c.account_id
    WHERE c.token_hash = $1 AND c.expires_at > clock_timestamp() LIMIT 1`, [hashToken(pendingToken)]);
  return rows.length === 1;
}

// ---- Passkey como alternativa ao código nas ações sensíveis ----------------------------------------------------------------
// Conta com passkey pode, em vez do código do aplicativo, provar a posse dela (com verificação do usuário) logo antes de exportar os dados,
// agendar a exclusão ou trocar a senha. A senha continua sendo pedida. O desafio de finalidade 'stepup' é de uso único, ligado à conta e à
// sessão; o resultado é uma concessão de 5 minutos e uso único para a mesma família de sessão e a mesma finalidade (consumeStepUp).

export function stepUpOptions(db: Database, account: string, token: string, support: Extract<Support, { available: true }>): Promise<LoginOptions | undefined> {
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return undefined;
    await lockAccount(tx, account);
    const { rows: keys } = await tx.query<{ credential_id: string }>('SELECT credential_id FROM account_passkey WHERE account_id = $1 ORDER BY created_at, id', [account]);
    if (!keys.length) return undefined;
    await tx.query("DELETE FROM account_passkey_challenge WHERE account_id = $1 AND purpose = 'stepup'", [account]);
    return { challenge: await issue(tx, 'stepup', account, hashToken(token)), rpId: support.rpId, timeout: 120_000, userVerification: 'required' as const,
      allowCredentials: keys.map(item => ({ type: 'public-key' as const, id: item.credential_id })) };
  }).catch(denyConflict<LoginOptions | undefined>(undefined));
}

export type StepUpResult = { ok: true; passkey: string } | { ok: false; reason: 'session' | 'challenge' | 'unknown' | 'invalid' | 'clone' };

export async function stepUpVerify(db: Database, account: string, token: string, purpose: StepUpPurpose, payload: AssertionPayload,
  support: Extract<Support, { available: true }>): Promise<StepUpResult> {
  const hash = hashToken(token);
  const checked = await verifyFor(db, payload, 'stepup', support, account);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  // O desafio nasceu na sessão do mesmo navegador: mesma família (a rotação do token no meio do caminho não invalida).
  const { rows: [same] } = await db.query(`SELECT 1 FROM session a JOIN session b ON b.family = a.family WHERE a.token_hash = $1 AND b.token_hash = $2`, [hash, checked.pending ?? '']);
  if (!same && checked.pending !== hash) return { ok: false, reason: 'challenge' };
  return db.transaction(async (tx): Promise<StepUpResult> => {
    if (!await lockSession(tx, account, hash)) return { ok: false, reason: 'session' };
    await lockAccount(tx, account);
    if (checked.row.account_id !== account) return { ok: false, reason: 'unknown' };
    if (!await advance(tx, checked.row, checked.signCount)) return { ok: false, reason: 'clone' };
    await tx.query(`INSERT INTO account_stepup_grant (account_id, family, purpose, expires_at)
      SELECT $1, family, $3, clock_timestamp() + make_interval(mins => $4::int) FROM session WHERE token_hash = $2
      ON CONFLICT (family, purpose) DO UPDATE SET expires_at = EXCLUDED.expires_at, account_id = EXCLUDED.account_id`, [account, hash, purpose, stepUpMinutes]);
    await tx.query('DELETE FROM account_stepup_grant WHERE expires_at < clock_timestamp() - interval \'1 day\' AND account_id = $1', [account]);
    return { ok: true, passkey: checked.row.id };
  }).catch(denyConflict<StepUpResult>({ ok: false, reason: 'session' }));
}
