import { createHash } from 'node:crypto';
import { denyConflict, lockSession } from './access-lock.ts';
import { hashToken } from './auth.ts';
import type { Database, Queryable } from './database.ts';
import { reauthAlertKinds } from './credential-reauth-migration.ts';
import { bridgeAlertKind } from './credential-migration.ts';
import { recoveryAlertKinds } from './recovery-migration.ts';
import { loginAlertKind } from './login-limit-migration.ts';
import { securityAlertKinds } from './security-alert-migration.ts';
import { revokeLoginTrust } from './two-factor.ts';

// Alertas de acesso suspeito e de alterações críticas (LGPD seção 3), só dentro do app (sem e-mail). Cada alerta é uma linha de
// security_alert com tipo (lista fechada), um detalhe curto e as datas. O aviso aparece em todas as páginas da conta (faixa no topo, até a
// pessoa marcar como visto) e na página /settings/alerts. "Não fui eu" encerra as outras sessões e esquece os dispositivos lembrados, e a
// tela leva à troca da senha. Nada além do necessário é coletado: o rótulo resumido do navegador e o prefixo de rede (IPv4 /24, IPv6 /48)
// já existem na lista de sessões e na trilha. Para saber se um aparelho é novo guarda-se só um SHA-256 do par rótulo + prefixo.
// Ordem de travas: sessão (FOR SHARE) -> trava consultiva da conta ('talkbyte.account.devices') -> linhas.

export type AlertKind = typeof securityAlertKinds[number] | typeof loginAlertKind | typeof reauthAlertKinds[number] | typeof bridgeAlertKind | typeof recoveryAlertKinds[number];
export const maxSeenDevices = 50;

export const alertTitles: Record<AlertKind, string> = {
  new_device: 'Novo acesso de um aparelho ou navegador que não estava na sua conta',
  password_change: 'A senha da conta foi trocada',
  twofactor_enable: 'A verificação em duas etapas foi ativada',
  twofactor_disable: 'A verificação em duas etapas foi desativada',
  passkey_add: 'Uma passkey foi criada',
  passkey_remove: 'Uma passkey foi removida',
  bridge_pair: 'Um código para parear um computador (Bridge) foi gerado',
  admin_invite: 'Um convite de administrador foi criado',
  admin_promotion: 'Uma pessoa foi promovida a administrador',
  data_export: 'Seus dados foram exportados',
  deletion_request: 'A exclusão da conta foi agendada',
  emergency_revoke: 'Uma revogação emergencial encerrou todas as sessões e credenciais',
  login_limit: 'Muitas senhas erradas na conta: novos acessos de aparelhos desconhecidos ficam em espera por alguns minutos',
  token_reuse: 'Um token de sessão antigo foi reutilizado; as sessões desse navegador foram encerradas',
  bridge_reuse: 'Uma credencial antiga do Bridge foi reutilizada; o computador foi desconectado. Se você não reconhece o uso, confira-o e pareie de novo',
  recovery_used: 'A conta foi recuperada: senha trocada, verificação em duas etapas e passkeys removidas, sessões e computadores encerrados',
  recovery_key_created: 'Uma chave de recuperação da conta foi criada ou trocada',
  recovery_key_requested: 'Foi pedida uma nova chave de recuperação sem a chave antiga; ela só passa a valer depois de 7 dias',
  recovery_operator_code: 'O responsável do servidor emitiu um código de recuperação para esta conta'
};

export async function raiseAlert(db: Queryable, account: string, kind: AlertKind, detail: string | null) {
  await db.query('INSERT INTO security_alert (account_id, kind, detail) VALUES ($1, $2, $3)', [account, kind, detail && detail.slice(0, 120)]);
}

/** Falha em silêncio para quem chama (o alerta não pode derrubar a operação já concluída). */
export async function tryAlert(db: Queryable, account: string, kind: AlertKind, detail: string | null = null) {
  try { await raiseAlert(db, account, kind, detail); } catch { console.error('Falha ao registrar alerta de segurança.'); }
}

const fingerprint = (account: string, label: string, prefix: string) => createHash('sha256').update(`talkbyte.seen-device:${account}\n${label}\n${prefix}`).digest('hex');

/** Registra o aparelho do login. A primeira vez que a conta aparece não gera alerta (não há com o que comparar); depois, aparelho novo gera. */
export function noteLogin(db: Database, account: string, label: string, prefix: string | null): Promise<boolean> {
  const print = fingerprint(account, label, prefix ?? '');
  return db.transaction(async tx => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.account.devices'), hashtext($1))", [account]);
    const { rows: [known] } = await tx.query<{ seen: boolean; total: number }>(
      'SELECT bool_or(fingerprint = $2) AS seen, count(*)::int AS total FROM account_seen_device WHERE account_id = $1', [account, print]);
    if (known?.seen) {
      await tx.query('UPDATE account_seen_device SET last_seen_at = clock_timestamp() WHERE account_id = $1 AND fingerprint = $2', [account, print]);
      return false;
    }
    await tx.query(`DELETE FROM account_seen_device WHERE account_id = $1 AND fingerprint IN (
      SELECT fingerprint FROM account_seen_device WHERE account_id = $1 ORDER BY last_seen_at DESC, fingerprint OFFSET $2::int)`, [account, maxSeenDevices - 1]);
    await tx.query('INSERT INTO account_seen_device (account_id, fingerprint) VALUES ($1, $2)', [account, print]);
    if (!known || known.total === 0) return false;
    await raiseAlert(tx, account, 'new_device', `${label} · rede ${prefix ?? 'desconhecida'}`);
    return true;
  });
}

export type AlertRow = { id: string; kind: AlertKind; detail: string | null; created: Date; seen: Date | null; how: 'seen' | 'not_me' | null };
export async function listAlerts(db: Queryable, account: string, limit = 30) {
  const { rows } = await db.query<{ id: string; kind: AlertKind; detail: string | null; created_at: Date; seen_at: Date | null; seen_how: 'seen' | 'not_me' | null }>(
    'SELECT id::text, kind, detail, created_at, seen_at, seen_how FROM security_alert WHERE account_id = $1 ORDER BY id DESC LIMIT $2::int', [account, limit]);
  return rows.map((row): AlertRow => ({ id: row.id, kind: row.kind, detail: row.detail, created: row.created_at, seen: row.seen_at, how: row.seen_how }));
}

const alertId = /^\d{1,18}$/;

/** Marca como visto um alerta (id) ou todos os não vistos da conta. Com sessão travada primeiro e filtro por conta: ninguém marca alerta alheio. */
export function markSeen(db: Database, account: string, token: string, which: string): Promise<number | undefined> {
  if (which !== 'all' && !alertId.test(which)) return Promise.resolve(0);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return undefined;
    const done = await tx.query(`UPDATE security_alert SET seen_at = clock_timestamp(), seen_how = 'seen'
      WHERE account_id = $1 AND seen_at IS NULL AND ($2::text = 'all' OR id = $2::bigint)`, [account, which]);
    return done.affectedRows ?? 0;
  }).catch(denyConflict<number | undefined>(undefined));
}

/** "Não fui eu": marca como não reconhecido, encerra as outras sessões (da família atual fica só a sessão em uso) e esquece dispositivos lembrados. */
export function notMe(db: Database, account: string, token: string, which: string): Promise<{ revoked: number } | undefined> {
  if (which !== 'all' && !alertId.test(which)) return Promise.resolve({ revoked: 0 });
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return undefined;
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.account.devices'), hashtext($1))", [account]);
    await tx.query(`UPDATE security_alert SET seen_at = clock_timestamp(), seen_how = 'not_me'
      WHERE account_id = $1 AND seen_at IS NULL AND ($2::text = 'all' OR id = $2::bigint)`, [account, which]);
    const { rows: [own] } = await tx.query<{ family: string }>('SELECT family::text FROM session WHERE token_hash = $1', [hashToken(token)]);
    await tx.query('SELECT token_hash FROM session WHERE account_id = $1 ORDER BY token_hash FOR UPDATE', [account]);
    const gone = await tx.query(`DELETE FROM session WHERE account_id = $1 AND family <> $2::uuid RETURNING pg_notify('talkbyte_access', scope_version::text)`, [account, own?.family ?? '00000000-0000-0000-0000-000000000000']);
    await revokeLoginTrust(tx, account);
    // Troca de chave ou código do responsável ainda não usados também caem (recovery.ts).
    await tx.query(`DELETE FROM account_recovery_pending WHERE account_id = $1 AND (kind = 'operator' OR ready_at > clock_timestamp())`, [account]);
    return { revoked: gone.affectedRows ?? gone.rows.length };
  }).catch(denyConflict<{ revoked: number } | undefined>(undefined));
}
