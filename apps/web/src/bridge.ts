import { retireDeviceLinks } from './device-link.ts';
import { randomBytes } from 'node:crypto';
import { denyConflict, lockSession, refusePhone } from './access-lock.ts';
import { hashToken } from './auth.ts';
import { ownsWorkspace, proveFactor, provePassword, ReauthError, type Proof, type ReauthReason } from './reauth.ts';
import { revokeDeviceJobs } from './revocation.ts';
import { tryAlert } from './security-alerts.ts';
import type { Database, Queryable } from './database.ts';

export type DeviceJob = { adapter: string; state: 'pending' | 'running' | 'cancelling' };
// Validade da credencial do Bridge (migração 1077). O Bridge troca o token sozinho depois de `rotationDays`; o anterior ainda entra por
// `overlapMinutes`. Sem nenhum contato por `inactivityDays`, o token deixa de valer e é preciso parear de novo.
export const rotationDays = 7;
export const overlapMinutes = 5;
export const inactivityDays = 90;
const expiryNoticeDays = 30;
const retiredKept = 20;

const alive = (alias: string) => `${alias}.revoked_at IS NULL AND ${alias}.active_at > clock_timestamp() - make_interval(days => ${inactivityDays})`;

export type Device = {
  expired?: boolean; expiresSoon?: Date | null; outdated?: boolean; revoke_reason?: 'token_reuse' | null;
  remote: 'pending' | 'running' | null;
  jobs: DeviceJob[];
  deadline: Date | null;
  id: string; name: string; last_seen_at: Date; revoked_at: Date | null };

export async function listDevices(db: Database, workspace: string, owner: string) {
  const { rows } = await db.query<Device>(`
    SELECT device.id, device.name, last_seen_at, revoked_at, revoke_reason,
      (revoked_at IS NULL AND active_at <= clock_timestamp() - make_interval(days => ${inactivityDays})) AS expired,
      CASE WHEN revoked_at IS NULL AND active_at <= clock_timestamp() - make_interval(days => ${inactivityDays - expiryNoticeDays})
        THEN active_at + make_interval(days => ${inactivityDays}) END AS "expiresSoon",
      (revoked_at IS NULL AND rotation_seen_at IS NULL AND active_at > token_issued_at + interval '30 seconds') AS outdated,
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
      `SELECT count(*)::int AS count FROM device WHERE workspace_id = $1 AND ${alive('device')}`, [pending.workspace_id]);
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

export type BridgeIdentity = { id: string; workspace_id: string; owner_id: string; stale: boolean };

// Leitura sem trava: uma troca de token em andamento é vista por inteiro (antes ou depois), e nos dois estados o token vale.
export async function getBridgeIdentity(db: Database, token: string): Promise<BridgeIdentity | undefined> {
  const { rows: [identity] } = await db.query<BridgeIdentity>(
    `SELECT device.id, device.workspace_id, workspace.owner_id, device.active_at < clock_timestamp() - interval '1 minute' AS stale
     FROM device JOIN workspace ON workspace.id = device.workspace_id
     WHERE device.id = talkbyte_device_id($1) AND ${alive('device')}`, [hashToken(token)]
  );
  return identity;
}

export async function touchDevice(db: Queryable, device: string) {
  const result = await db.query('UPDATE device SET last_seen_at = now(), active_at = clock_timestamp() WHERE id = $1 AND revoked_at IS NULL', [device]);
  return Boolean(result.affectedRows);
}

export async function heartbeat(db: Database, token: string) {
  const identity = await getBridgeIdentity(db, token);
  return identity ? touchDevice(db, identity.id) : false;
}

export type Rotation = { due: boolean; applied: boolean } | 'stale' | undefined;

// Sem `next`: responde se já está na hora de trocar. Com `next` (gerado e gravado pelo Bridge ANTES de enviar): passa a valer no lugar do
// atual. Repetir o mesmo pedido é inofensivo, então uma queda no meio se resolve reenviando. Trava só a linha do dispositivo.
export async function rotateDeviceToken(db: Database, token: string, next?: string): Promise<Rotation> {
  const identity = await getBridgeIdentity(db, token);
  if (!identity) return;
  const presented = hashToken(token);
  return db.transaction(async (tx): Promise<Rotation> => {
    const { rows: [device] } = await tx.query<{ token_hash: string; due: boolean }>(`SELECT token_hash,
      token_issued_at <= clock_timestamp() - make_interval(days => $2::int) AS due FROM device WHERE id = $1 AND revoked_at IS NULL FOR UPDATE`,
    [identity.id, rotationDays]);
    if (!device) return;
    await tx.query('UPDATE device SET rotation_seen_at = COALESCE(rotation_seen_at, clock_timestamp()) WHERE id = $1', [identity.id]);
    if (next === undefined) return { due: device.due && device.token_hash === presented, applied: false };
    const proposed = hashToken(next);
    if (device.token_hash === proposed) return { due: false, applied: true };
    // Quem apresenta o token já substituído não escolhe o próximo.
    if (device.token_hash !== presented) return 'stale';
    if (!device.due) return { due: false, applied: false };
    const { rows: used } = await tx.query('SELECT 1 FROM device_retired_token WHERE token_hash = $1', [proposed]);
    if (used.length) return 'stale';
    await tx.query(`INSERT INTO device_retired_token (token_hash, device_id, accept_until)
      VALUES ($1, $2, clock_timestamp() + make_interval(mins => $3::int))`, [device.token_hash, identity.id, overlapMinutes]);
    await tx.query('UPDATE device SET token_hash = $2, token_issued_at = clock_timestamp() WHERE id = $1', [identity.id, proposed]);
    await tx.query(`DELETE FROM device_retired_token WHERE device_id = $1 AND token_hash IN (
      SELECT token_hash FROM device_retired_token WHERE device_id = $1 ORDER BY retired_at DESC, token_hash OFFSET $2::int)`, [identity.id, retiredKept]);
    return { due: false, applied: true };
  });
}

// Token já trocado e fora da janela: há uma cópia da credencial em uso. Revoga o dispositivo (uma única vez) e avisa o dono.
export async function revokeReusedToken(db: Database, token: string) {
  const { rows: [found] } = await db.query<{ id: string; name: string; workspace_id: string; owner_id: string }>(`
    SELECT device.id, device.name, device.workspace_id, workspace.owner_id FROM device_retired_token k
    JOIN device ON device.id = k.device_id JOIN workspace ON workspace.id = device.workspace_id
    WHERE k.token_hash = $1 AND k.accept_until <= clock_timestamp() AND device.revoked_at IS NULL`, [hashToken(token)]);
  if (!found) return;
  const revoked = await revokeDevices(db, found.workspace_id, found.owner_id, found.id);
  if (!revoked.length) return;
  await db.query("UPDATE device SET revoke_reason = 'token_reuse' WHERE id = $1", [found.id]);
  await tryAlert(db, found.owner_id, 'bridge_reuse', `Computador: ${found.name}`);
  return { device: found.id, owner: found.owner_id, jobs: revoked[0].jobs };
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
