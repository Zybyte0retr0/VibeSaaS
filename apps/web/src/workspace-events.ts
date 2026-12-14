import type { ServerResponse } from 'node:http';
import type { Database, Queryable } from './database.ts';
import type { Access, Viewer } from './auth.ts';
import { hashToken } from './auth.ts';

// Only a retired random version crosses the database notification channel.
// NOTIFY is delivered to listeners after commit, never after rollback.
export function invalidate(tx: Queryable, version: string) {
  return tx.query("SELECT pg_notify('talkbyte_access', $1)", [version]);
}

type Check = () => Promise<boolean>;
const checks = new WeakMap<ServerResponse, Check>();
export async function currentStream(response: ServerResponse) {
  const check = checks.get(response);
  return !response.destroyed && !response.writableEnded && (!check || await check());
}

export function workspaceEvents(db: Database, retire?:(id:string)=>void) {
  const open = new Map<ServerResponse, string[]>();
  const ready = db.watchAccess?.(version => {
    retire?.(version);
    for (const [res, versions] of open) {
      if (version && !versions.includes(version)) continue;
      if (res.headersSent && !res.writableEnded) res.end('event: revoked\ndata: {}\n\n');
      else res.destroy();
    }
  });
  return async (res: ServerResponse, viewer: Viewer, access: Access, token: string, direct?: string, attempt?:string) => {
    await ready;
    const versions = [viewer.scope, access.access_version];
    const args = [hashToken(token), access.workspace_id, viewer.scope, access.access_version];
    if (direct) {
      const { rows: [peer] } = await db.query<{access_version: string}>(`
        SELECT a.access_version FROM direct_access d JOIN workspace_access a
          ON a.account_id=d.peer_id AND a.workspace_id=d.workspace_id
        WHERE d.workspace_id=$1 AND d.account_id=$2 AND d.id=$3`, [access.workspace_id, viewer.id, direct]);
      if (!peer) return false;
      versions.push(peer.access_version);
    }
    const peerVersion = versions[2] ?? null;
    let link:string|null = null;
    if (attempt) {
      const {rows:[job]}=await db.query<{device_link_id:string|null}>(`
        SELECT j.device_link_id FROM agent_job j JOIN session s ON s.account_id=j.owner_id
        WHERE j.id::text=$1 AND j.workspace_id=$2 AND s.token_hash=$3
          AND (NOT s.mobile OR EXISTS (SELECT FROM active_device_link l
            WHERE l.id=j.device_link_id AND l.mobile_session_family=s.family_id))`,[attempt,access.workspace_id,args[0]]);
      if (!job) return false;
      link = job.device_link_id;
      if (link) versions.push(link);
    }
    const check = async () => {
      const { rows } = await db.query(`
        SELECT 1 FROM session s JOIN workspace_access a ON a.account_id=s.account_id
        WHERE s.token_hash=$1 AND a.workspace_id=$2 AND s.active_workspace=$2
          AND s.scope_version=$3 AND a.access_version=$4 AND s.expires_at>clock_timestamp()
          AND ($6::uuid IS NULL OR EXISTS (SELECT FROM active_device_link WHERE id=$6))
          AND ($5::uuid IS NULL OR EXISTS (SELECT FROM workspace_access p
            WHERE p.workspace_id=$2 AND p.access_version=$5))`, [...args,peerVersion,link]);
      return !!rows.length && !res.destroyed && !res.writableEnded;
    };
    if (res.destroyed) return false;
    open.set(res, versions);
    checks.set(res, check);
    res.once('close', () => open.delete(res));
    return check();
  };
}
