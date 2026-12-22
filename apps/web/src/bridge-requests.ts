import { hashToken } from './auth.ts';
import { deviceToken } from './bridge.ts';
import type { Database } from './database.ts';
import { enforceStartLimit } from './limits.ts';

export type BridgeRequest = {
  id: string;
  name: string;
  state: 'pending' | 'approved' | 'denied' | 'cancelled' | 'expired' | 'revoked';
};

export const maxPendingRequests = 5;

export async function requestBridgeStatus(db: Database, workspace: string, owner: string, device: string) {
  return db.transaction(async tx => {
    await enforceStartLimit(tx, 'status.request', owner, `SELECT count(*)::int AS total FROM bridge_request r
      JOIN device d ON d.id=r.device_id JOIN workspace w ON w.id=d.workspace_id
      WHERE w.owner_id=$1 AND r.created_at > clock_timestamp() - interval '1 hour'`, 'pedidos de status');
    // Trava a linha do dispositivo: dois pedidos paralelos não passam juntos do teto.
    const { rows: [target] } = await tx.query<{ id: string }>(`
      SELECT device.id FROM device JOIN workspace ON workspace.id = device.workspace_id
      WHERE workspace.id = $1 AND workspace.owner_id = $2 AND device.id = $3 AND device.revoked_at IS NULL
        AND talkbyte_device_allows(device.id, 'diagnostic', NULL)
      FOR UPDATE OF device
    `, [workspace, owner, device]);
    if (!target) return false;
    await tx.query("DELETE FROM bridge_request WHERE device_id = $1 AND created_at < now() - interval '7 days'", [device]);
    const result = await tx.query(`
      INSERT INTO bridge_request (device_id, operation)
      SELECT $1, 'bridge.status'
      WHERE (SELECT count(*) FROM bridge_request WHERE device_id = $1 AND state = 'pending' AND expires_at > now()) < $2
    `, [device, maxPendingRequests]);
    return Boolean(result.affectedRows);
  });
}

export async function cancelBridgeRequest(db: Database, workspace: string, owner: string, id: string) {
  const result = await db.query(`
    UPDATE bridge_request SET state = 'cancelled', resolved_at = now()
    FROM device JOIN workspace ON workspace.id = device.workspace_id
    WHERE device.id = bridge_request.device_id AND workspace.id = $1 AND workspace.owner_id = $2
      AND bridge_request.id = $3 AND state = 'pending' AND expires_at > now()
      AND device.revoked_at IS NULL
  `, [workspace, owner, id]);
  return Boolean(result.affectedRows);
}

export async function listBridgeRequests(db: Database, workspace: string, owner: string) {
  const { rows } = await db.query<BridgeRequest>(`
    SELECT bridge_request.id, device.name,
      CASE WHEN state <> 'pending' THEN state
           WHEN device.revoked_at IS NOT NULL THEN 'revoked'
           WHEN expires_at <= now() THEN 'expired'
           ELSE 'pending' END AS state
    FROM bridge_request JOIN device ON device.id = bridge_request.device_id
    JOIN workspace ON workspace.id = device.workspace_id
    WHERE workspace.id = $1 AND workspace.owner_id = $2
    ORDER BY created_at DESC, bridge_request.id DESC LIMIT 50
  `, [workspace, owner]);
  return rows;
}

export async function nextBridgeRequest(db: Database, token: string) {
  const { rows: [entry] } = await db.query<{ id: string | null; operation: 'bridge.status' | null }>(`
    SELECT next.id, next.operation FROM device
    LEFT JOIN LATERAL (
      SELECT id, operation FROM bridge_request
      WHERE device_id = device.id AND state = 'pending' AND expires_at > now()
      ORDER BY created_at, id LIMIT 1
    ) next ON true
    WHERE ${deviceToken('device', '$1')} AND device.revoked_at IS NULL
  `, [hashToken(token)]);
  return entry;
}

export async function decideBridgeRequest(db: Database, token: string, id: string, decision: 'approved' | 'denied') {
  const result = await db.query(`
    UPDATE bridge_request SET state = $3, resolved_at = now()
    FROM device
    WHERE bridge_request.device_id = device.id AND ${deviceToken('device', '$1')} AND bridge_request.id = $2
      AND device.revoked_at IS NULL AND state = 'pending' AND expires_at > now()
      AND ($3::text <> 'approved' OR talkbyte_device_allows(device.id, 'diagnostic', NULL))
  `, [hashToken(token), id, decision]);
  return Boolean(result.affectedRows);
}
