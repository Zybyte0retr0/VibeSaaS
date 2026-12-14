import { currentStream } from './workspace-events.ts';
import type { ServerResponse } from 'node:http';
import { hashToken } from './auth.ts';
import type { Database } from './database.ts';
import { createHmac, randomBytes } from 'node:crypto';
import type { Message } from './views.ts';
import { markDelivered } from './read-state.ts';

// Short-lived grouping key. Identical display names must not merge different authors.
const groupingKey = randomBytes(32);
export function authorGroup(id?: string) {
  return id ? createHmac('sha256', groupingKey).update(id).digest('hex').slice(0, 20) : '';
}

export function validCursor(value: string) {
  return /^\d{1,19}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

export async function openStream(
  db: Database, response: ServerResponse, token: string, workspace: string, channel: string, cursor: string, account?: string
) {
  const params = [hashToken(token), workspace, channel];
  return streamMessages(response, cursor, async after => {
    const result = await db.query<Message | { id: null }>(`
    WITH allowed AS (
      SELECT channel.id FROM session
      JOIN workspace_access access ON access.account_id = session.account_id
      JOIN channel ON channel.workspace_id = access.workspace_id
      WHERE session.token_hash = $1 AND session.expires_at > now()
        AND channel.workspace_id = $2 AND channel.id = $3
    )
    SELECT true AS allowed, next.id, next.body, next.created_at, next.author, next.author_id
    FROM allowed LEFT JOIN LATERAL (
      SELECT message.id::text AS id, body, created_at, message.author_id, account.name AS author
      FROM message JOIN account ON account.id = message.author_id
      WHERE message.channel_id = allowed.id AND message.id > $4::bigint
      ORDER BY message.id LIMIT 100
    ) next ON true
  `, [...params, after]);
    if (account) markDelivered(db, workspace, account, token, 'channel', channel, result.rows);
    return result;
  });
}

export async function streamMessages(
  response: ServerResponse, cursor: string, read: (after: string) => Promise<{ rows: (Message | { id: null })[] }>
) {
  const initial = await read(cursor);
  if (!initial.rows.length || !await currentStream(response)) return false;
  if (response.destroyed) return true;
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'X-Accel-Buffering': 'no',
    'Cache-Control': 'no-store, no-transform'
  });
  response.write('retry: 2000\n\n');

  let timer: NodeJS.Timeout;
  function write(data: string) {
    if (response.destroyed || response.writableEnded) return false;
    if (response.write(data)) return true;
    response.end();
    return false;
  }
  function pump(rows: (Message | { id: null })[]) {
    if (response.destroyed || response.writableEnded) return;
    if (!rows.length) {
      write('event: revoked\ndata: {}\n\n');
      response.end();
      return;
    }
    for (const message of rows) {
      if (!message.id) {
        if (!write(': heartbeat\n\n')) return;
        continue;
      }
      if (!write(`id: ${message.id}\nevent: message\ndata: ${JSON.stringify({ ...message, group: authorGroup(message.author_id), author_id: undefined })}\n\n`)) return;
      cursor = message.id;
    }
    timer = setTimeout(async () => {
      try {
        const batch = await read(cursor);
        pump(await currentStream(response) ? batch.rows : []);
      } catch {
        response.end();
      }
    }, 1000);
  }
  response.once('close', () => clearTimeout(timer));
  pump(initial.rows);
  return true;
}
