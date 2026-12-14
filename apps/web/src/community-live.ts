import type { ServerResponse } from 'node:http';
import { hashToken } from './auth.ts';
import type { Database } from './database.ts';
import { messagesAfter } from './communities.ts';
import { authorGroup } from './live.ts';

// One stream per tab. It ends when the session, the membership version or the room stops matching,
// either by database notification after commit or by the check before every batch.
export function communityEvents(db: Database) {
  const open = new Map<ServerResponse, string>();
  const ready = db.watchAccess?.(version => {
    for (const [res, current] of open) {
      if (version && version !== current) continue;
      if (res.headersSent && !res.writableEnded) res.end('event: revoked\ndata: {}\n\n');
      else res.destroy();
    }
  });

  return async (res: ServerResponse, account: string, token: string, community: string, room: string, cursor: string) => {
    await ready;
    const tokenHash = hashToken(token);
    const { rows: [start] } = await db.query<{ version: string; now: Date }>(`
      SELECT m.access_version AS version, clock_timestamp() AS now FROM session s
      JOIN community_member m ON m.account_id=s.account_id
      JOIN community_room r ON r.community_id=m.community_id
      WHERE s.token_hash=$1 AND s.account_id=$2 AND s.expires_at > clock_timestamp()
        AND m.community_id=$3 AND m.state='active' AND r.id=$4`, [tokenHash, account, community, room]);
    if (!start || res.destroyed) return false;
    const version = start.version;
    let since = start.now;
    const current = async () => {
      const { rows } = await db.query(`
        SELECT 1 FROM session s JOIN community_member m ON m.account_id=s.account_id
        WHERE s.token_hash=$1 AND s.expires_at > clock_timestamp() AND m.community_id=$2
          AND m.state='active' AND m.access_version=$3`, [tokenHash, community, version]);
      return rows.length === 1 && !res.destroyed && !res.writableEnded;
    };
    open.set(res, version);
    res.once('close', () => open.delete(res));
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
      'Cache-Control': 'no-store, no-transform'
    });
    res.write('retry: 2000\n\n');

    let timer: NodeJS.Timeout | undefined;
    const write = (data: string) => !res.destroyed && !res.writableEnded && res.write(data);
    const tick = async () => {
      try {
        if (!await current()) {
          if (!res.writableEnded && !res.destroyed) res.end('event: revoked\ndata: {}\n\n');
          return;
        }
        for (const message of await messagesAfter(db, account, room, cursor)) {
          const { author_id, ...rest } = message;
          write(`id: ${message.id}\nevent: message\ndata: ${JSON.stringify({ ...rest, group: authorGroup(author_id), author_id })}\n\n`);
          cursor = message.id;
        }
        const { rows: removed } = await db.query<{ id: string; removed_at: Date }>(`
          SELECT id::text, removed_at FROM community_message WHERE room_id=$1 AND removed_at > $2 AND id <= $3::bigint
          ORDER BY removed_at, id LIMIT 100`, [room, since, cursor]);
        for (const row of removed) {
          write(`event: removed\ndata: ${JSON.stringify({ id: row.id })}\n\n`);
          since = row.removed_at;
        }
        write(': heartbeat\n\n');
        timer = setTimeout(tick, 1000);
      } catch {
        res.end();
      }
    };
    res.once('close', () => clearTimeout(timer));
    await tick();
    return true;
  };
}
