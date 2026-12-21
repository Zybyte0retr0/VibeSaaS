import type { ServerResponse } from 'node:http';
import { hashToken } from './auth.ts';
import type { Database } from './database.ts';
import { liveHub, type CommunityConn, type CommunityThreadConn } from './live-hub.ts';
import { presenceProfile } from './presence.ts';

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

  return async (res: ServerResponse, account: string, token: string, community: string, room: string, cursor: string, parent = '') => {
    await ready;
    const tokenHash = hashToken(token);
    const { rows: [start] } = await db.query<{ version: string; now: string }>(`
      SELECT m.access_version AS version, to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS now FROM session s
      JOIN community_member m ON m.account_id=s.account_id
      JOIN community_room r ON r.community_id=m.community_id
      WHERE s.token_hash=$1 AND s.account_id=$2 AND s.expires_at > clock_timestamp()
        AND m.community_id=$3 AND m.state='active' AND r.id=$4
        AND ($5='' OR EXISTS (SELECT FROM community_message msg WHERE msg.id=NULLIF($5,'')::bigint AND msg.room_id=r.id AND msg.community_id=m.community_id
          AND NOT EXISTS (SELECT FROM account_block b WHERE b.blocker_id=s.account_id AND b.blocked_id=msg.author_id)))`,
      [tokenHash, account, community, room, parent]);
    if (!start || res.destroyed) return false;
    const version = start.version;
    const since = start.now;
    open.set(res, version);
    res.once('close', () => open.delete(res));
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
      'Cache-Control': 'no-store, no-transform'
    });
    res.write('retry: 2000\n\n');

    // Entrega inicial e ticks seguintes passam pelo agendador central (uma consulta por tick para todas as salas).
    const profile = await presenceProfile(db, account);
    if (res.destroyed) return true;
    const conn: CommunityConn | CommunityThreadConn = parent
      ? { kind: 'cthread', name: profile.name, hidden: profile.hidden, res, tokenHash, account, community, room, parent, version, after: cursor, cursor, since, sinceId: '0', validatedAt: Date.now() }
      : { kind: 'community', name: profile.name, hidden: profile.hidden, res, tokenHash, account, community, room, version, after: cursor, cursor, since, sinceId: '0', rsince: since, rsinceId: '0', psince: since, psinceId: '0', validatedAt: Date.now() };
    const hub = liveHub(db);
    try {
      await hub.deliverNow(conn);
      hub.add(conn);
    } catch {
      res.end();
    }
    return true;
  };
}
