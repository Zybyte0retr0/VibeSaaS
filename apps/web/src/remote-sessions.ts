import { hashToken } from './auth.ts';
import { deviceToken as deviceMatch } from './bridge.ts';
import type { Database, Queryable } from './database.ts';
import { enforceStartLimit } from './limits.ts';

export const probeOperation = 'bridge.probe';
export type RemoteState = 'pending' | 'running' | 'completed' | 'denied' | 'cancelled' | 'expired' | 'revoked';
export type RemoteSession = { id: string; name: string; state: RemoteState };
export type RemoteEvent = { sequence: number; state: RemoteState; created_at: Date };

export async function settleRemote(db: Queryable, workspace: string | string[] | null, deviceToken: string | null) {
  await db.query(`
    WITH updated AS (
      UPDATE remote_session SET
        state = CASE WHEN device.revoked_at IS NOT NULL THEN 'revoked' ELSE 'expired' END,
        sequence = sequence + 1
      FROM device
      WHERE device.id = remote_session.device_id AND remote_session.state IN ('pending', 'running')
        AND (device.revoked_at IS NOT NULL OR remote_session.expires_at <= now())
        AND (device.workspace_id = ANY($1::uuid[]) OR ${deviceMatch('device', '$2')})
      RETURNING remote_session.id, sequence, state
    )
    INSERT INTO remote_session_event (session_id, sequence, state) SELECT id, sequence, state FROM updated
  `, [workspace === null ? null : [workspace].flat(), deviceToken]);
}
const settle = settleRemote;

export async function createRemoteSession(db: Database, workspace: string, owner: string, device: string) {
  return db.transaction(async tx => {
    await enforceStartLimit(tx, 'remote.start', owner, `SELECT count(*)::int AS total FROM remote_session r
      JOIN device d ON d.id=r.device_id JOIN workspace w ON w.id=d.workspace_id
      WHERE w.owner_id=$1 AND r.created_at > clock_timestamp() - interval '1 hour'`, 'diagnósticos');
    await settle(tx, workspace, null);
    const { rows: [created] } = await tx.query<{ session_id: string }>(`
      WITH created AS (
        INSERT INTO remote_session (device_id, operation)
        SELECT device.id, 'bridge.probe' FROM device
        JOIN workspace ON workspace.id = device.workspace_id
        WHERE workspace.id = $1 AND workspace.owner_id = $2 AND device.id = $3 AND device.revoked_at IS NULL
          AND talkbyte_device_allows(device.id, 'diagnostic', NULL)
        ON CONFLICT DO NOTHING
        RETURNING id, sequence, state
      )
      INSERT INTO remote_session_event (session_id, sequence, state) SELECT id, sequence, state FROM created
      RETURNING session_id
    `, [workspace, owner, device]);
    return created?.session_id;
  });
}

export async function remoteDeviceSession(db: Database, token: string) {
  const credential = hashToken(token);
  await settle(db, null, credential);
  const { rows: [session] } = await db.query<{
    id: string; operation: typeof probeOperation; state: 'pending' | 'running'; sequence: number;
  }>(`
    SELECT remote_session.id, operation, state, sequence
    FROM remote_session JOIN device ON device.id = remote_session.device_id
    WHERE ${deviceMatch('device', '$1')} AND revoked_at IS NULL AND expires_at > now()
      AND state IN ('pending', 'running')
  `, [credential]);
  return session;
}

const deviceTransitions = {
  approve: ['pending', 'running'],
  deny: ['pending', 'denied'],
  complete: ['running', 'completed']
} as const;
export type RemoteAction = keyof typeof deviceTransitions;
export function isRemoteAction(value: string): value is RemoteAction {
  return Object.hasOwn(deviceTransitions, value);
}

export async function transitionRemoteSession(db: Database, token: string, id: string, sequence: number, action: RemoteAction) {
  const credential = hashToken(token);
  const [from, target] = deviceTransitions[action];
  const result = await db.query(`
    WITH authorized AS MATERIALIZED (
      SELECT id FROM device WHERE ${deviceMatch('device', '$1')} AND revoked_at IS NULL FOR UPDATE
    ), updated AS (
      UPDATE remote_session SET state = $5, sequence = sequence + 1
      FROM authorized
      WHERE authorized.id = remote_session.device_id
        AND remote_session.id = $2 AND remote_session.sequence = $3 AND remote_session.state = $4
        AND remote_session.operation = 'bridge.probe' AND expires_at > now()
        AND ($6::text <> 'approve' OR talkbyte_device_allows(authorized.id, 'diagnostic', NULL))
      RETURNING remote_session.id, sequence, state
    )
    INSERT INTO remote_session_event (session_id, sequence, state) SELECT id, sequence, state FROM updated
  `, [credential, id, sequence, from, target, action]);
  return Boolean(result.affectedRows);
}

export async function cancelRemoteSession(db: Database, workspace: string, owner: string, id: string) {
  const result = await db.query(`
    WITH updated AS (
      UPDATE remote_session SET state = 'cancelled', sequence = sequence + 1
      FROM device JOIN workspace ON workspace.id = device.workspace_id
      WHERE device.id = remote_session.device_id AND workspace.id = $1 AND workspace.owner_id = $2
        AND remote_session.id = $3 AND state IN ('pending', 'running') AND expires_at > now()
        AND device.revoked_at IS NULL
      RETURNING remote_session.id, sequence, state
    )
    INSERT INTO remote_session_event (session_id, sequence, state) SELECT id, sequence, state FROM updated
  `, [workspace, owner, id]);
  return Boolean(result.affectedRows);
}

export async function listRemoteSessions(db: Database, workspace: string, owner: string) {
  await settle(db, workspace, null);
  const { rows } = await db.query<RemoteSession>(`
    SELECT remote_session.id, device.name, state
    FROM remote_session JOIN device ON device.id = remote_session.device_id
    JOIN workspace ON workspace.id = device.workspace_id
    WHERE workspace.id = $1 AND workspace.owner_id = $2
    ORDER BY remote_session.created_at DESC, remote_session.id LIMIT 50
  `, [workspace, owner]);
  return rows;
}

export async function readRemoteEvents(db: Database, token: string, workspace: string, id: string, after: number) {
  await settle(db, workspace, null);
  const { rows } = await db.query<RemoteEvent & { session_state: RemoteState; sequence: number | null }>(`
    SELECT remote_session.state AS session_state, event.sequence, event.state, event.created_at
    FROM session JOIN workspace ON workspace.owner_id = session.account_id
    JOIN device ON device.workspace_id = workspace.id
    JOIN remote_session ON remote_session.device_id = device.id
    LEFT JOIN remote_session_event event ON event.session_id = remote_session.id AND event.sequence > $4
    WHERE session.token_hash = $1 AND session.expires_at > now() AND workspace.id = $2 AND remote_session.id = $3
    ORDER BY event.sequence
  `, [hashToken(token), workspace, id, after]);
  return rows;
}
