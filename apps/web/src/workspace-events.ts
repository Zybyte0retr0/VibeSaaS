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
// Versões do vínculo de cada stream, lidas pelo agendador central para revalidar todas as conexões em lote.
const bindings = new WeakMap<ServerResponse, { scope: string; version: string; peer: string | null }>();
export function streamBinding(response: ServerResponse) { return bindings.get(response); }

export async function currentStream(response: ServerResponse) {
  const check = checks.get(response);
  return !response.destroyed && !response.writableEnded && (!check || await check());
}

export function workspaceEvents(db: Database) {
  const open = new Map<ServerResponse, string[]>();
  const ready = db.watchAccess?.(version => {
    for (const [res, versions] of open) {
      if (version && !versions.includes(version)) continue;
      if (res.headersSent && !res.writableEnded) res.end('event: revoked\ndata: {}\n\n');
      else res.destroy();
    }
  });
  return async (res: ServerResponse, viewer: Viewer, access: Access, token: string, direct?: string) => {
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
    const check = async () => {
      const { rows } = await db.query(`
        SELECT 1 FROM session s JOIN workspace_access a ON a.account_id=s.account_id
        WHERE s.token_hash=$1 AND a.workspace_id=$2 AND s.active_workspace=$2
          AND s.scope_version=$3 AND a.access_version=$4 AND s.expires_at>clock_timestamp()
          AND NOT EXISTS (SELECT 1 FROM membership m WHERE m.workspace_id=a.workspace_id
            AND m.account_id=s.account_id AND m.role='guest' AND m.expires_at<=clock_timestamp())
          AND ($5::uuid IS NULL OR EXISTS (SELECT FROM workspace_access p
            WHERE p.workspace_id=$2 AND p.access_version=$5))`, [...args, versions[2] ?? null]);
      return !!rows.length && !res.destroyed && !res.writableEnded;
    };
    if (res.destroyed) return false;
    open.set(res, versions);
    checks.set(res, check);
    bindings.set(res, { scope: viewer.scope, version: access.access_version, peer: versions[2] ?? null });
    res.once('close', () => open.delete(res));
    return check();
  };
}
