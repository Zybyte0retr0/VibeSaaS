import { livePhotos, photoFields } from './photos.ts';
import { currentStream, streamBinding } from './workspace-events.ts';
import { authorGroup, liveHub, type WorkspaceConn } from './live-hub.ts';
import type { ServerResponse } from 'node:http';
import { hashToken } from './auth.ts';
import { scoped, scopedRead } from './row-security.ts';
import type { Database, Queryable } from './database.ts';
import type { Message } from './views.ts';
import { markDelivered } from './read-state.ts';
import { presenceProfile } from './presence.ts';

export { authorGroup } from './live-hub.ts';

export function validCursor(value: string) {
  return /^\d{1,19}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

// Início da janela de alterações (edição e exclusão): a tela guarda o instante em que foi montada (menos 60 s de folga de relógio)
// e a reconexão do EventSource repete a mesma URL, então nada feito depois da montagem se perde. Formato fixo, comparável como texto.
const sinceFormat = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/;
export const sinceText = (ms: number) => new Date(ms).toISOString().replace('Z', '000Z');
export const pageSince = () => sinceText(Date.now() - 60_000);
export function normalizeSince(value?: string | null) {
  const floor = sinceText(Date.now() - 7 * 86_400_000);
  if (!value || !sinceFormat.test(value) || value < floor || Number.isNaN(Date.parse(value))) return pageSince();
  return value;
}

export async function openStream(
  db: Database, response: ServerResponse, token: string, workspace: string, channel: string, cursor: string, account?: string, since?: string | null
) {
  const params = [hashToken(token), workspace, channel];
  return streamMessages(db, response, cursor, { kind: 'channel', workspace, target: channel, parent: null, tokenHash: params[0], account, since }, (tx, after) => tx.query<Message | { id: null }>(`
    WITH allowed AS (
      SELECT channel.id FROM session
      JOIN workspace_access access ON access.account_id = session.account_id
      JOIN channel ON channel.workspace_id = access.workspace_id
      WHERE session.token_hash = $1 AND session.expires_at > now()
        AND channel.workspace_id = $2 AND channel.id = $3
    )
    SELECT true AS allowed, next.id, next.body, next.created_at, next.author, next.author_id, next.edited, next.deleted
    FROM allowed LEFT JOIN LATERAL (
      SELECT message.id::text AS id, CASE WHEN deleted_at IS NULL THEN body ELSE '' END AS body, created_at, message.author_id, account.name AS author,
        edited_at IS NOT NULL AS edited, deleted_at IS NOT NULL AS deleted
      FROM message JOIN account ON account.id = message.author_id
      WHERE message.channel_id = allowed.id AND message.id > $4::bigint
      ORDER BY message.id LIMIT 100
    ) next ON true
  `, [...params, after]), rows => {
    if (account) markDelivered(db, workspace, account, token, 'channel', channel, rows);
  });
}

export type StreamSpec = Pick<WorkspaceConn, 'kind' | 'workspace' | 'target' | 'parent' | 'tokenHash'> & { account?: string; since?: string | null };

// A primeira leitura (e a checagem de acesso) é feita aqui, por conexão. As seguintes ficam com o agendador central.
export async function streamMessages(
  db: Database, response: ServerResponse, cursor: string, spec: StreamSpec,
  read: (tx: Queryable, after: string) => Promise<{ rows: (Message | { id: null })[] }>,
  delivered?: (rows: { id: string | null }[]) => void
) {
  if (!spec.account && scoped(db, 'chat')) return false;
  const initial = spec.account
    ? await scopedRead(db, 'chat', spec.account, spec.workspace, tx => read(tx, cursor), spec.tokenHash)
    : await read(db, cursor);
  if (!initial.rows.length) return false;
  const profile = spec.account ? await presenceProfile(db, spec.account) : undefined;
  if (!await currentStream(response)) return false;
  delivered?.(initial.rows);
  const photos = await livePhotos(db, initial.rows as { author_id?: string }[]);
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
    if (!response.write(`id: ${message.id}\nevent: message\ndata: ${JSON.stringify({ ...message, group: authorGroup(message.author_id), ...photoFields(photos, message.author_id), mine: spec.account !== undefined && spec.account === message.author_id })}\n\n`)) {
      response.end();
      return true;
    }
    cursor = message.id;
  }
  const binding = streamBinding(response);
  const since = normalizeSince(spec.since);
  liveHub(db).add({
    ...spec, ...(profile ? { name: profile.name, hidden: profile.hidden } : {}), res: response, after: cursor, validatedAt: Date.now(),
    since, sinceId: '0', ...(spec.kind === 'thread' ? { rootSince: since } : {}),
    scope: binding?.scope ?? null, version: binding?.version ?? null, peer: binding?.peer ?? null
  });
  return true;
}
