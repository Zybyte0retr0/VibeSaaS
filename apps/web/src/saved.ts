import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { lockRate, maxSavedMessages, ResourceLimit } from './limits.ts';
import type { ChangeKind } from './message-edit.ts';

// Salvar para depois (migração 1082). A lista é privada e não copia o texto: a mensagem é relida a cada vez, com o acesso
// conferido na própria consulta. Apagada ou sem acesso, ela some da lista.
// Ordem de travas: sessão → taxa (advisory por conta) → associações (FOR SHARE) → mensagem.
const column = { channel: 'message_id', thread: 'reply_id', direct: 'direct_id' } as const;
// $1 = workspace, $2 = conta, $3 = id da mensagem.
const visible = {
  channel: `SELECT m.id::text AS id, m.channel_id::text AS channel, NULL::text AS parent, NULL::text AS conversation FROM message m
    JOIN channel c ON c.id = m.channel_id JOIN workspace_access a ON a.workspace_id = c.workspace_id
    WHERE c.workspace_id = $1 AND a.account_id = $2 AND m.id = $3::bigint AND m.deleted_at IS NULL FOR SHARE OF m`,
  thread: `SELECT m.id::text AS id, c.id::text AS channel, m.parent_id::text AS parent, NULL::text AS conversation FROM channel_reply m
    JOIN message p ON p.id = m.parent_id JOIN channel c ON c.id = p.channel_id JOIN workspace_access a ON a.workspace_id = c.workspace_id
    WHERE c.workspace_id = $1 AND a.account_id = $2 AND m.id = $3::bigint AND m.deleted_at IS NULL FOR SHARE OF m`,
  direct: `SELECT m.id::text AS id, NULL::text AS channel, NULL::text AS parent, m.conversation_id::text AS conversation FROM direct_message m
    JOIN direct_read_access a ON a.id = m.conversation_id
    WHERE a.workspace_id = $1 AND a.account_id = $2 AND m.id = $3::bigint AND m.deleted_at IS NULL FOR SHARE OF m`
} as const;
const live = 'EXISTS (SELECT 1 FROM session WHERE account_id = $1 AND token_hash = $3 AND expires_at > clock_timestamp())';
// Instruções fixas por tipo; os valores entram sempre por parâmetro. $1 = conta, $2 = mensagem, $3 = sessão.
const statements = (field: string) => ({
  remove: `DELETE FROM saved_message WHERE account_id = $1 AND ${field} = $2::bigint AND ${live}`,
  count: `SELECT count(*)::int AS total, COALESCE(bool_or(${field} = $2::bigint), false) AS there FROM saved_message WHERE account_id = $1`,
  add: `INSERT INTO saved_message (account_id, ${field}) SELECT $1, $2::bigint WHERE ${live}
    ON CONFLICT (account_id, ${field}) WHERE ${field} IS NOT NULL DO NOTHING`,
  found: `SELECT ${field}::text AS id FROM saved_message WHERE account_id = $1 AND ${field} = ANY($2::bigint[])`
});
const own = { channel: statements(column.channel), thread: statements(column.thread), direct: statements(column.direct) };
const changes = {
  remove: `DELETE FROM saved_message WHERE account_id = $1 AND id = $2::bigint AND ${live}`,
  done: `UPDATE saved_message SET done_at = clock_timestamp() WHERE account_id = $1 AND id = $2::bigint AND ${live}`,
  reopen: `UPDATE saved_message SET done_at = NULL WHERE account_id = $1 AND id = $2::bigint AND ${live}`
};
export type SavedWhere = { channel: string | null; parent: string | null; conversation: string | null };

// undefined: sem sessão, sem acesso, apagada ou inexistente (a mesma resposta).
export async function setSaved(
  db: Database, workspace: string, account: string, token: string, kind: ChangeKind, id: string, save: boolean
): Promise<SavedWhere | undefined> {
  const tokenHash = hashToken(token);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash, workspace)) return undefined;
    await lockRate(tx, 'saved.write', account);
    await tx.query('SELECT account_id FROM membership WHERE workspace_id = $1 AND account_id = $2 FOR SHARE', [workspace, account]).catch(accessLockError);
    const { rows: [where] } = await tx.query<SavedWhere>(visible[kind], [workspace, account, id]).catch(accessLockError);
    if (!where) return undefined;
    if (!save) {
      await tx.query(own[kind].remove, [account, id, tokenHash]);
      return where;
    }
    const { rows: [count] } = await tx.query<{ total: number; there: boolean }>(own[kind].count, [account, id]);
    if (!count.there && Number(count.total) >= maxSavedMessages) {
      throw new ResourceLimit(`Você já tem ${maxSavedMessages} mensagens salvas. Remova alguma em "Salvos".`, 409);
    }
    await tx.query(own[kind].add, [account, id, tokenHash]);
    return where;
  }).catch(denyConflict(undefined));
}

// Concluir, reabrir ou remover pela página "Salvos": só a própria linha, mesmo que a mensagem já tenha sumido.
export async function changeSaved(db: Database, account: string, token: string, id: string, action: 'done' | 'reopen' | 'remove') {
  const tokenHash = hashToken(token);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash)) return false;
    const result = await tx.query(changes[action], [account, id, tokenHash]);
    return Boolean(result.affectedRows);
  }).catch(denyConflict(false));
}

export async function attachSaved<T extends { id: string; saved?: boolean }>(db: Queryable, kind: ChangeKind, messages: T[], account: string) {
  if (!messages.length) return;
  const { rows } = await db.query<{ id: string }>(own[kind].found, [account, messages.map(item => item.id)]);
  const found = new Set(rows.map(row => row.id));
  for (const message of messages) message.saved = found.has(message.id);
}

export type SavedItem = SavedWhere & {
  id: string; kind: ChangeKind; message: string; workspace: string; space: string; room: string | null; author: string; body: string; sent_at: Date; done: boolean;
};

// $1 = conta. Cada ramo parte do acesso atual; workspace que exige 2FA de quem não tem não aparece.
const allowed = (workspace: string) => `NOT EXISTS (SELECT 1 FROM workspace_policy p JOIN workspace_access role ON role.workspace_id = p.workspace_id
  WHERE p.workspace_id = ${workspace} AND role.account_id = $1 AND p.require_two_factor AND role.role <> 'owner'
    AND NOT EXISTS (SELECT 1 FROM account_totp t WHERE t.account_id = $1 AND t.enabled_at IS NOT NULL))`;
const listing = `
  SELECT s.id, 'channel' AS kind, m.id AS message, c.workspace_id AS workspace, c.id::text AS channel, NULL::text AS parent, NULL::text AS conversation,
    c.name AS room, m.author_id, m.body, m.created_at AS sent_at, s.done_at
  FROM saved_message s JOIN message m ON m.id = s.message_id AND m.deleted_at IS NULL JOIN channel c ON c.id = m.channel_id
  JOIN workspace_access a ON a.workspace_id = c.workspace_id AND a.account_id = s.account_id
  WHERE s.account_id = $1
  UNION ALL
  SELECT s.id, 'thread', r.id, c.workspace_id, c.id::text, r.parent_id::text, NULL, c.name, r.author_id, r.body, r.created_at, s.done_at
  FROM saved_message s JOIN channel_reply r ON r.id = s.reply_id AND r.deleted_at IS NULL JOIN message m ON m.id = r.parent_id
  JOIN channel c ON c.id = m.channel_id JOIN workspace_access a ON a.workspace_id = c.workspace_id AND a.account_id = s.account_id
  WHERE s.account_id = $1
  UNION ALL
  SELECT s.id, 'direct', d.id, a.workspace_id, NULL, NULL, a.id::text, NULL, d.author_id, d.body, d.created_at, s.done_at
  FROM saved_message s JOIN direct_message d ON d.id = s.direct_id AND d.deleted_at IS NULL
  JOIN direct_read_access a ON a.id = d.conversation_id AND a.account_id = s.account_id
  WHERE s.account_id = $1`;

export async function listSaved(db: Queryable, account: string, only?: string): Promise<SavedItem[]> {
  const { rows } = await db.query<SavedItem>(`
    SELECT x.id::text AS id, x.kind, x.message::text AS message, x.workspace, w.name AS space, x.channel, x.parent, x.conversation, x.room,
      author.name AS author, x.body, x.sent_at, x.done_at IS NOT NULL AS done
    FROM (${listing}) x JOIN workspace w ON w.id = x.workspace JOIN account author ON author.id = x.author_id
    WHERE ${allowed('x.workspace')} AND ($2::bigint IS NULL OR x.id = $2::bigint)
    ORDER BY x.done_at IS NOT NULL, x.id DESC LIMIT $3::int`, [account, only ?? null, maxSavedMessages]);
  return rows;
}
