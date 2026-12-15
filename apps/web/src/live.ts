import { currentStream, streamBinding } from './workspace-events.ts';
import { authorGroup, liveHub, type WorkspaceConn } from './live-hub.ts';
import type { ServerResponse } from 'node:http';
import { hashToken } from './auth.ts';
import type { Database } from './database.ts';
import type { Message } from './views.ts';
import { markDelivered } from './read-state.ts';
import { presenceProfile } from './presence.ts';

export { authorGroup } from './live-hub.ts';

export function validCursor(value: string) {
  return /^\d{1,19}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

export async function openStream(
  db: Database, response: ServerResponse, token: string, workspace: string, channel: string, cursor: string, account?: string
) {
  const params = [hashToken(token), workspace, channel];
  return streamMessages(db, response, cursor, { kind: 'channel', workspace, target: channel, parent: null, tokenHash: params[0], account }, async after => {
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

export type StreamSpec = Pick<WorkspaceConn, 'kind' | 'workspace' | 'target' | 'parent' | 'tokenHash'> & { account?: string };

// A primeira leitura (e a checagem de acesso) é feita aqui, por conexão. As seguintes ficam com o agendador central.
export async function streamMessages(
  db: Database, response: ServerResponse, cursor: string, spec: StreamSpec,
  read: (after: string) => Promise<{ rows: (Message | { id: null })[] }>
) {
  const initial = await read(cursor);
  if (!initial.rows.length || !await currentStream(response)) return false;
  const profile = spec.account ? await presenceProfile(db, spec.account) : undefined;
  if (response.destroyed) return true;
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'X-Accel-Buffering': 'no',
    'Cache-Control': 'no-store, no-transform'
  });
  response.write('retry: 2000\n\n');
  for (const message of initial.rows) {
    if (!message.id) {
      response.write(': heartbeat\n\n');
      continue;
    }
    if (!response.write(`id: ${message.id}\nevent: message\ndata: ${JSON.stringify({ ...message, group: authorGroup(message.author_id), author_id: undefined })}\n\n`)) {
      response.end();
      return true;
    }
    cursor = message.id;
  }
  const binding = streamBinding(response);
  liveHub(db).add({
    ...spec, ...(profile ? { name: profile.name, hidden: profile.hidden } : {}), res: response, after: cursor, validatedAt: Date.now(),
    scope: binding?.scope ?? null, version: binding?.version ?? null, peer: binding?.peer ?? null
  });
  return true;
}
