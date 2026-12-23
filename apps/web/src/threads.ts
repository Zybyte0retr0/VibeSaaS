import { restrictRows, scopedRead } from './row-security.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import { wakeLive } from './live-wake.ts';
import type { ServerResponse } from 'node:http';
import { hashToken } from './auth.ts';
import type { Database } from './database.ts';
import { streamMessages } from './live.ts';
import type { Channel, Message } from './views.ts';
import { sendKey } from './send-key.ts';

export type ChannelThread = {
  channel: Channel;
  parent: Message;
  replies: Message[];
  total: string;
  older?: string;
};

export async function readChannelThread(
  db: Database, workspace: string, account: string, channel: string, parent: string, before: string | null
): Promise<ChannelThread | undefined> {
  return scopedRead(db, 'chat', account, workspace, async tx => {
    const { rows } = await tx.query<{
      channel_name: string; parent_author: string; parent_body: string; parent_created_at: Date; id: string | null; sent: string | null;
      author: string; author_id: string; body: string; created_at: Date; total: string; edited: boolean; deleted: boolean;
      parent_author_id: string; parent_edited: boolean; parent_deleted: boolean;
    }>(`
      SELECT c.name AS channel_name, author.name AS parent_author, m.author_id AS parent_author_id,
        CASE WHEN m.deleted_at IS NULL THEN m.body ELSE '' END AS parent_body, m.edited_at IS NOT NULL AS parent_edited, m.deleted_at IS NOT NULL AS parent_deleted,
        m.created_at AS parent_created_at, recent.sent, recent.id, recent.author, recent.author_id, recent.body, recent.created_at, recent.edited, recent.deleted, counts.total
      FROM channel c
      JOIN workspace_access access ON access.workspace_id = c.workspace_id
      JOIN message m ON m.channel_id = c.id
      JOIN account author ON author.id = m.author_id
      CROSS JOIN LATERAL (SELECT count(*)::text AS total FROM channel_reply WHERE parent_id = m.id) counts
      LEFT JOIN LATERAL (
        SELECT r.id::text AS id, reply_author.name AS author, r.author_id, CASE WHEN r.deleted_at IS NULL THEN r.body ELSE '' END AS body, r.created_at, r.id AS order_id,
          r.edited_at IS NOT NULL AS edited, r.deleted_at IS NOT NULL AS deleted,
          CASE WHEN r.author_id = $2 THEN split_part(r.send_key, '.', 1) END AS sent
        FROM channel_reply r JOIN account reply_author ON reply_author.id = r.author_id
        WHERE r.parent_id = m.id AND ($5::bigint IS NULL OR r.id < $5)
        ORDER BY r.id DESC LIMIT 51
      ) recent ON true
      WHERE c.workspace_id = $1 AND access.account_id = $2 AND c.id = $3 AND m.id = $4
      ORDER BY recent.order_id DESC
    `, [workspace, account, channel, parent, before]);
    if (!rows.length) return;
    const [root] = rows;
    const replies = rows.slice(0, 50).flatMap(({ id, author, author_id, body, created_at, edited, deleted, sent }) =>
      id ? [{ id, author, author_id, body, created_at, edited, deleted, sent }] : []);
    return {
      channel: { id: channel, name: root.channel_name },
      parent: { id: parent, author: root.parent_author, author_id: root.parent_author_id, body: root.parent_body, created_at: root.parent_created_at,
        edited: root.parent_edited, deleted: root.parent_deleted },
      total: root.total,
      older: rows.length > 50 ? replies.at(-1)?.id : undefined,
      replies: replies.reverse()
    };
  });
}

export async function sendChannelReply(
  db: Database, workspace: string, account: string, token: string, channel: string, parent: string, body: string, key?: string | null
) {
  const tokenHash = hashToken(token);
  const stored = sendKey(key, body);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash, workspace)) return false;

    // Membership revocation and this reply write must serialize.
    await tx.query('SELECT account_id FROM membership WHERE workspace_id = $1 AND account_id = $2 FOR SHARE',
      [workspace, account]).catch(accessLockError);
    // Lock the root before assigning a reply ID so an SSE cursor cannot skip a late commit.
    const { rows: [allowed] } = await tx.query(`
      SELECT m.id FROM message m JOIN channel c ON c.id = m.channel_id
      JOIN workspace_access access ON access.workspace_id = c.workspace_id
      WHERE c.workspace_id = $1 AND access.account_id = $2 AND c.id = $3 AND m.id = $4
        AND access.role IN ('owner', 'administrator', 'member')
      FOR UPDATE OF m
    `, [workspace, account, channel, parent]);
    if (!allowed) return false;

    await restrictRows(db, tx, 'chat', account, workspace, tokenHash);
    if (stored && (await tx.query('SELECT id FROM channel_reply WHERE parent_id = $1 AND author_id = $2 AND send_key IN ($3, split_part($3, \'.\', 1))', [parent, account, stored])).rows.length) return true;
    const result = await tx.query(`
      INSERT INTO channel_reply (parent_id, author_id, body, send_key)
      SELECT $1, $2, $3, NULLIF($5::text, '') FROM session
      WHERE account_id = $2 AND token_hash = $4 AND expires_at > clock_timestamp()
    `, [parent, account, body, tokenHash, stored]);
    if (result.affectedRows) await wakeLive(tx, 'thread', parent);
    return Boolean(result.affectedRows);
  }).catch(denyConflict(false));
}

export function streamChannelThread(
  db: Database, response: ServerResponse, token: string, workspace: string, channel: string, parent: string, cursor: string, account?: string, since?: string | null
) {
  const parameters = [hashToken(token), workspace, channel, parent];
  return streamMessages(db, response, cursor, { kind: 'thread', workspace, target: channel, parent, tokenHash: parameters[0], account, since }, (tx, after) => tx.query<Message | { id: null }>(`
    WITH allowed AS (
      SELECT m.id FROM message m JOIN channel c ON c.id = m.channel_id
      JOIN workspace_access access ON access.workspace_id = c.workspace_id
      JOIN session ON session.account_id = access.account_id
      WHERE session.token_hash = $1 AND session.expires_at > now()
        AND c.workspace_id = $2 AND c.id = $3 AND m.id = $4
    )
    SELECT next.id, next.author, next.author_id, next.body, next.created_at, next.edited, next.deleted FROM allowed
    LEFT JOIN LATERAL (
      SELECT r.id::text AS id, account.name AS author, r.author_id, CASE WHEN r.deleted_at IS NULL THEN r.body ELSE '' END AS body, r.created_at,
        r.edited_at IS NOT NULL AS edited, r.deleted_at IS NOT NULL AS deleted
      FROM channel_reply r JOIN account ON account.id = r.author_id
      WHERE r.parent_id = allowed.id AND r.id > $5::bigint ORDER BY r.id LIMIT 100
    ) next ON true
  `, [...parameters, after]));
}
