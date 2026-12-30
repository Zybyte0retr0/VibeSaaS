import { restrictRows, scopedRead } from './row-security.ts';
import { lockSession, accessLockError, denyConflict } from './access-lock.ts';
import { wakeLive } from './live-wake.ts';
import type { ServerResponse } from 'node:http';
import { hashToken } from './auth.ts';
import type { Database, Queryable } from './database.ts';
import { streamMessages } from './live.ts';
import type { Message } from './views.ts';
import { markDelivered } from './read-state.ts';
import { sendKey } from './send-key.ts';

export type DirectContact = { id: string; name: string; latest?: string; peer_id?: string };

export async function listDirect(db: Database, workspace: string, account: string, filter: string) {
  const { rows: contacts } = await db.query<DirectContact>(`
    SELECT peer.id, peer.name FROM workspace_access target
    JOIN account peer ON peer.id = target.account_id
    -- O próprio acesso é conferido uma vez (EXISTS), não repetido para cada contato.
    WHERE target.workspace_id = $1 AND peer.id <> $2 AND target.role <> 'guest'
      AND EXISTS (SELECT 1 FROM workspace_access self WHERE self.workspace_id = $1 AND self.account_id = $2 AND self.role <> 'guest')
      AND ($3 = '' OR strpos(lower(peer.name), lower($3)) > 0)
    ORDER BY peer.name, peer.id LIMIT 100
  `, [workspace, account, filter]);
  return scopedRead(db, 'chat', account, workspace, async tx => {
    const { rows: conversations } = await tx.query<DirectContact>(`
      SELECT access.id, peer.id AS peer_id, peer.name,
        (SELECT m.id::text FROM direct_message m WHERE m.conversation_id = ANY(ARRAY[access.id]) ORDER BY m.conversation_id, m.id DESC LIMIT 1) AS latest
      FROM direct_read_access access
      JOIN direct_conversation c ON c.id = access.id
      JOIN account peer ON peer.id = access.peer_id
      WHERE access.workspace_id = $1 AND access.account_id = $2
      ORDER BY c.created_at DESC, c.id LIMIT 100
    `, [workspace, account]);
    return { contacts, conversations };
  });
}

function lockParticipants(tx: Queryable, workspace: string, account: string, peer: string) {
  // A membership deletion either wins before the write or waits for it to commit.
  return tx.query(`
    SELECT account_id FROM membership
    WHERE workspace_id = $1 AND account_id IN ($2, $3) ORDER BY account_id FOR SHARE
  `, [workspace, account, peer]).catch(accessLockError);
}

export async function startDirect(db: Database, workspace: string, account: string, token: string, peer: string) {
  const tokenHash = hashToken(token);
  if (account === peer) return;
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash, workspace)) return;
    await lockParticipants(tx, workspace, account, peer);
    await tx.query(`
      INSERT INTO direct_conversation (workspace_id, first_id, second_id)
      SELECT self.workspace_id, LEAST(self.account_id, peer.account_id), GREATEST(self.account_id, peer.account_id)
      FROM workspace_access self JOIN workspace_access peer ON peer.workspace_id = self.workspace_id
      WHERE self.workspace_id = $1 AND self.account_id = $2 AND peer.account_id = $3
        AND self.account_id <> peer.account_id AND self.role <> 'guest' AND peer.role <> 'guest'
        AND EXISTS (SELECT 1 FROM session WHERE account_id=$2 AND token_hash=$4 AND expires_at > clock_timestamp())
      ON CONFLICT (workspace_id, first_id, second_id) DO NOTHING
    `, [workspace, account, peer, tokenHash]);
    const { rows: [conversation] } = await tx.query<{ id: string }>(`
      SELECT id FROM direct_access WHERE workspace_id = $1 AND account_id = $2 AND peer_id = $3
        AND EXISTS (SELECT 1 FROM session WHERE account_id=$2 AND token_hash=$4 AND expires_at > clock_timestamp())
    `, [workspace, account, peer, tokenHash]);
    return conversation?.id;
  }).catch(denyConflict(undefined));
}

export async function readDirect(db: Database, workspace: string, account: string, conversation: string, before: string | null) {
  return scopedRead(db, 'chat', account, workspace, async tx => {
    const { rows } = await tx.query<{ peer: string; removed: boolean; id: string | null; author: string; author_id: string; body: string; created_at: Date; edited: boolean; deleted: boolean; sent: string | null }>(`
      SELECT account.name AS peer, account.removed_at IS NOT NULL AS removed, recent.id, recent.author, recent.author_id, recent.body, recent.created_at,
        recent.edited, recent.deleted, recent.sent
      FROM direct_read_access access JOIN account ON account.id = access.peer_id
      LEFT JOIN LATERAL (
        SELECT m.id::text AS id, author.name AS author, m.author_id, CASE WHEN m.deleted_at IS NULL THEN m.body ELSE '' END AS body, m.created_at, m.id AS order_id,
          m.edited_at IS NOT NULL AS edited, m.deleted_at IS NOT NULL AS deleted,
          CASE WHEN m.author_id = $2 THEN split_part(m.send_key, '.', 1) END AS sent
        FROM direct_message m JOIN account author ON author.id = m.author_id
        WHERE m.conversation_id = access.id AND ($4::bigint IS NULL OR m.id < $4)
        ORDER BY m.id DESC LIMIT 51
      ) recent ON true
      WHERE access.workspace_id = $1 AND access.account_id = $2 AND access.id = $3
      ORDER BY recent.order_id DESC
    `, [workspace, account, conversation, before]);
    if (!rows.length) return;
    const messages = rows.slice(0, 50).flatMap(({ id, author, author_id, body, created_at, edited, deleted, sent }) =>
      id ? [{ id, author, author_id, body, created_at, edited, deleted, sent }] : []);
    return { peer: rows[0].peer, removed: rows[0].removed, older: rows.length > 50 ? messages.at(-1)?.id : undefined, messages: messages.reverse() };
  });
}

export async function sendDirect(db: Database, workspace: string, account: string, token: string, conversation: string, body: string, key?: string | null) {
  const tokenHash = hashToken(token);
  const stored = sendKey(key, body);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash, workspace)) return false;
    const { rows: [access] } = await tx.query<{ peer_id: string }>(`
      SELECT peer_id FROM direct_access WHERE workspace_id = $1 AND account_id = $2 AND id = $3
    `, [workspace, account, conversation]);
    if (!access) return false;
    await lockParticipants(tx, workspace, account, access.peer_id);
    // Serialize writes to this conversation so the cursor cannot skip a late commit.
    const { rows: [locked] } = await tx.query(`
      SELECT c.id FROM direct_conversation c JOIN direct_access access ON access.id = c.id
      WHERE c.workspace_id = $1 AND access.account_id = $2 AND c.id = $3 FOR UPDATE OF c
    `, [workspace, account, conversation]);
    if (!locked) return false;
    await restrictRows(db, tx, 'chat', account, workspace, tokenHash);
    if (stored && (await tx.query('SELECT id FROM direct_message WHERE conversation_id = $1 AND author_id = $2 AND send_key IN ($3, split_part($3, \'.\', 1))',
      [conversation, account, stored])).rows.length) return true;
    const result = await tx.query(`
      INSERT INTO direct_message (conversation_id, author_id, body, send_key)
      SELECT id, $2, $4, NULLIF($6::text, '') FROM direct_access WHERE workspace_id = $1 AND account_id = $2 AND id = $3
        AND EXISTS (SELECT 1 FROM session WHERE account_id=$2 AND token_hash=$5 AND expires_at > clock_timestamp())
    `, [workspace, account, conversation, body, tokenHash, stored]);
    if (result.affectedRows) await wakeLive(tx, 'direct', conversation);
    return Boolean(result.affectedRows);
  }).catch(denyConflict(false));
}

export function streamDirect(
  db: Database, response: ServerResponse, token: string, workspace: string, conversation: string, cursor: string, account?: string, since?: string | null
) {
  return streamMessages(db, response, cursor, { kind: 'direct', workspace, target: conversation, parent: null, tokenHash: hashToken(token), account, since }, (tx, after) => tx.query<Message | { id: null }>(`
    WITH allowed AS (
      SELECT access.id FROM session
      JOIN direct_access access ON access.account_id = session.account_id
      WHERE session.token_hash = $1 AND session.expires_at > now()
        AND access.workspace_id = $2 AND access.id = $3
    )
    SELECT next.id, next.author, next.author_id, next.body, next.created_at, next.edited, next.deleted FROM allowed LEFT JOIN LATERAL (
      SELECT m.id::text AS id, account.name AS author, m.author_id, CASE WHEN m.deleted_at IS NULL THEN m.body ELSE '' END AS body, m.created_at,
        m.edited_at IS NOT NULL AS edited, m.deleted_at IS NOT NULL AS deleted
      FROM direct_message m JOIN account ON account.id = m.author_id
      WHERE m.conversation_id = allowed.id AND m.id > $4::bigint ORDER BY m.id LIMIT 100
    ) next ON true
  `, [hashToken(token), workspace, conversation, after]), rows => {
    if (account) markDelivered(db, workspace, account, token, 'direct', conversation, rows);
  });
}

// Leitura permitida e escrita não: a outra ponta excluiu a conta (a conversa fica só para leitura).
export async function directPeerRemoved(db: Queryable, workspace: string, account: string, conversation: string) {
  const { rows } = await db.query(`
    SELECT 1 FROM direct_read_access access JOIN account peer ON peer.id = access.peer_id
    WHERE access.workspace_id = $1 AND access.account_id = $2 AND access.id = $3 AND peer.removed_at IS NOT NULL`,
  [workspace, account, conversation]);
  return rows.length > 0;
}
