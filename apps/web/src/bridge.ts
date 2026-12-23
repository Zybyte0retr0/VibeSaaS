import { retireDeviceLinks } from './device-link.ts';
import { randomBytes } from 'node:crypto';
import { denyConflict, lockSession, refusePhone } from './access-lock.ts';
import { hashToken } from './auth.ts';
import { ownsWorkspace, proveFactor, provePassword, ReauthError, type Proof, type ReauthReason } from './reauth.ts';
import { revokeDeviceJobs } from './revocation.ts';
import type { Database, Queryable } from './database.ts';

export type DeviceJob = { adapter: string; state: 'pending' | 'running' | 'cancelling' };
export type Device = {
  remote: 'pending' | 'running' | null;
  jobs: DeviceJob[];
  deadline: Date | null;
  id: string; name: string; last_seen_at: Date; revoked_at: Date | null };

export async function listDevices(db: Database, workspace: string, owner: string) {
  const { rows } = await db.query<Device>(`
    SELECT device.id, device.name, last_seen_at, revoked_at,
      r.state AS remote, coalesce(j.jobs, '[]'::json) AS jobs, least(r.expires_at, j.expires_at) AS deadline FROM device
    LEFT JOIN remote_session r ON r.device_id=device.id AND r.state IN ('pending','running') AND r.expires_at > now()
    LEFT JOIN LATERAL (SELECT json_agg(json_build_object('adapter', adapter, 'state', state) ORDER BY adapter) AS jobs,
        min(expires_at) AS expires_at FROM agent_job
      WHERE device_id=device.id AND state IN ('pending','running','cancelling') AND expires_at > now()) j ON true
    JOIN workspace ON workspace.id = device.workspace_id
    WHERE workspace.id = $1 AND workspace.owner_id = $2 ORDER BY device.name, device.id
  `, [workspace, owner]);
  return rows;
}

// Tetos por workspace: códigos em aberto e dispositivos ativos. Os mapas em memória do servidor
// (workers, limites) são globais; sem teto, uma conta esgotaria a vaga das demais.
export const maxPairingCodes = 5;
export const maxDevices = 10;
const lock = (tx: Queryable, workspace: string) =>
  tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.device.pair'), hashtext($1))", [workspace]);

// Só diz se há código de pareamento ainda válido (para a tela de Dispositivos); nunca devolve o código.
export async function hasOpenPairing(db: Database, workspace: string, owner: string) {
  const { rows } = await db.query(`SELECT 1 FROM device_pairing p JOIN workspace w ON w.id = p.workspace_id
    WHERE p.workspace_id = $1 AND w.owner_id = $2 AND p.expires_at > clock_timestamp() LIMIT 1`, [workspace, owner]);
  return rows.length > 0;
}

// Sessão → segundo fator → trava dos pareamentos. A senha (e o código, com 2FA) é exigida aqui: lança ReauthError.
export async function newPairing(db: Database, workspace: string, owner: string, token: string, proof?: Proof): Promise<
  { code: string; expires: number } | 'limit' | undefined
> {
  if (!await ownsWorkspace(db, workspace, owner)) return;
  await provePassword(db, owner, proof);
  const code = randomBytes(32).toString('base64url');
  type Outcome = { code: string; expires: number } | 'limit' | { denied: ReauthReason } | undefined;
  const outcome = await db.transaction(async (tx): Promise<Outcome> => {
    if (!await lockSession(tx, owner, hashToken(token), workspace)) return;
    await refusePhone(tx, hashToken(token));
    const denied = await proveFactor(db, tx, owner, token, proof, 'bridge_pair');
    if (denied) return { denied };
    await lock(tx, workspace);
    await tx.query('DELETE FROM device_pairing WHERE workspace_id = $1 AND expires_at <= now()', [workspace]);
    const { rows: [open] } = await tx.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM device_pairing WHERE workspace_id = $1', [workspace]);
    if (open.count >= maxPairingCodes) return 'limit';
    const result = await tx.query<{ expires_at: Date }>(`
      INSERT INTO device_pairing (token_hash, workspace_id)
      SELECT $3, id FROM workspace WHERE id = $1 AND owner_id = $2 RETURNING expires_at
    `, [workspace, owner, hashToken(code)]);
    return result.rows[0] && { code, expires: result.rows[0].expires_at.getTime() };
  }).catch(denyConflict<Outcome>(undefined));
  if (typeof outcome === 'object' && 'denied' in outcome) throw new ReauthError(outcome.denied);
  return outcome;
}

// Devolve 'limit' sem consumir o código quando o workspace já tem o máximo de dispositivos ativos.
export async function pairDevice(db: Database, code: string, name: string) {
  const token = randomBytes(32).toString('base64url');
  return db.transaction(async tx => {
    const { rows: [pending] } = await tx.query<{ workspace_id: string }>(
      'SELECT workspace_id FROM device_pairing WHERE token_hash = $1 AND expires_at > now()', [hashToken(code)]);
    if (!pending) return;
    await lock(tx, pending.workspace_id);
    const { rows: [active] } = await tx.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM device WHERE workspace_id = $1 AND revoked_at IS NULL', [pending.workspace_id]);
    if (active.count >= maxDevices) return 'limit' as const;
    const { rows: [device] } = await tx.query<{ id: string }>(`
      WITH pairing AS (
        DELETE FROM device_pairing WHERE token_hash = $1 AND expires_at > now()
        RETURNING workspace_id
      )
      INSERT INTO device (workspace_id, name, token_hash)
      SELECT workspace_id, $2, $3 FROM pairing RETURNING id
    `, [hashToken(code), name, hashToken(token)]);
    return device && { id: device.id, token };
  });
}

export async function heartbeat(db: Database, token: string) {
  const result = await db.query(`
    UPDATE device SET last_seen_at = now() WHERE token_hash = $1 AND revoked_at IS NULL
  `, [hashToken(token)]);
  return Boolean(result.affectedRows);
}

export async function revokeDevices(db: Database, workspace: string, owner: string, device: string | null) {
  return db.transaction(async tx => {
    await lock(tx, workspace);
    // Aparelhos ligados a este computador saem antes (mesma ordem de travas do vínculo: sessão, vínculo, computador).
    await retireDeviceLinks(tx, owner, workspace, device);
    const result = await tx.query<{ id: string }>(`
      UPDATE device SET revoked_at = now() FROM workspace
      WHERE device.workspace_id = workspace.id AND workspace.id = $1 AND workspace.owner_id = $2
        AND ($3::uuid IS NULL OR device.id = $3) AND revoked_at IS NULL RETURNING device.id
    `, [workspace, owner, device]);
    if (device === null) {
      await tx.query(`DELETE FROM device_pairing USING workspace WHERE workspace.id=$1 AND workspace.owner_id=$2
        AND device_pairing.workspace_id=workspace.id`, [workspace, owner]);
    }
    return revokeDeviceJobs(tx, result.rows.map(row => row.id));
  });
}

export async function getBridgeIdentity(db: Database, token: string) {
  const { rows: [identity] } = await db.query<{ id: string; workspace_id: string; owner_id: string }>(
    `SELECT device.id, device.workspace_id, workspace.owner_id FROM device JOIN workspace ON workspace.id = device.workspace_id
     WHERE device.token_hash = $1 AND device.revoked_at IS NULL`, [hashToken(token)]
  );
  return identity;
}
