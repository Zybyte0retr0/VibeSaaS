import { retireLinks } from './device-link.ts';
import { randomBytes } from 'node:crypto';
import { hashToken } from './auth.ts';
import type { Database } from './database.ts';

export type Device = { id: string; name: string; last_seen_at: Date; revoked_at: Date | null };

export async function listDevices(db: Database, workspace: string, owner: string) {
  const { rows } = await db.query<Device>(`
    SELECT device.id, device.name, last_seen_at, revoked_at FROM device
    JOIN workspace ON workspace.id = device.workspace_id
    WHERE workspace.id = $1 AND workspace.owner_id = $2 ORDER BY device.name, device.id
  `, [workspace, owner]);
  return rows;
}

export async function newPairing(db: Database, workspace: string, owner: string) {
  const code = randomBytes(32).toString('base64url');
  const result = await db.query<{ expires_at: Date }>(`
    INSERT INTO device_pairing (token_hash, workspace_id)
    SELECT $3, id FROM workspace WHERE id = $1 AND owner_id = $2 RETURNING expires_at
  `, [workspace, owner, hashToken(code)]);
  return result.rows[0] && { code, expires: result.rows[0].expires_at.getTime() };
}

export async function pairDevice(db: Database, code: string, name: string) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [device] } = await db.query<{ id: string }>(`
    WITH pairing AS (
      DELETE FROM device_pairing WHERE token_hash = $1 AND expires_at > now()
      RETURNING workspace_id
    )
    INSERT INTO device (workspace_id, name, token_hash)
    SELECT workspace_id, $2, $3 FROM pairing RETURNING id
  `, [hashToken(code), name, hashToken(token)]);
  return device && { id: device.id, token };
}

export async function heartbeat(db: Database, token: string) {
  const result = await db.query(`
    UPDATE device SET last_seen_at = now() WHERE token_hash = $1 AND revoked_at IS NULL
  `, [hashToken(token)]);
  return Boolean(result.affectedRows);
}

export async function revokeDevice(db: Database, workspace: string, owner: string, device: string) {
  return db.transaction(async tx => {
    const result = await tx.query(`
      UPDATE device SET revoked_at = now() FROM workspace
      WHERE device.workspace_id = workspace.id AND workspace.id = $1 AND workspace.owner_id = $2
        AND device.id = $3 AND revoked_at IS NULL
    `, [workspace, owner, device]);
    if (!result.affectedRows) return;
    await tx.query(`UPDATE limit_meter m SET reminder_requested=false FROM agent_connection c
      WHERE m.connection_id=c.id AND c.device_id=$1 AND m.reminder_requested`,[device]);
    const linked = await retireLinks(tx,{device});
    const { rows } = await tx.query<{ session_id: string }>(`
      WITH changed AS (
        UPDATE agent_job SET state = 'revoked', sequence = sequence + 1, finished_at = now(),
          end_reason = 'device_revoked'
        WHERE device_id = $1 AND state IN ('pending', 'running', 'cancelling')
        RETURNING id, sequence, state, end_reason
      )
      INSERT INTO agent_job_event (session_id, sequence, state, kind, reason)
      SELECT id, sequence, state, 'state', end_reason FROM changed RETURNING session_id
    `, [device]);
    return linked.concat(rows.map(row => row.session_id));
  });
}

export async function getBridgeIdentity(db: Database, token: string) {
  const { rows: [identity] } = await db.query<{ id: string; workspace_id: string }>(
    'SELECT id, workspace_id FROM device WHERE token_hash = $1 AND revoked_at IS NULL', [hashToken(token)]
  );
  return identity;
}
