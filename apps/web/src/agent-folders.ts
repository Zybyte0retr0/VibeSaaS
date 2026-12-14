import { lockOwner, type Principal } from './device-link.ts';
import type { Database, Queryable } from './database.ts';

// The server keeps an opaque id and a label. Paths never leave the computer.
export type FolderInput = { id: string; label: string };
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const maxFoldersPerDevice = 256;

export function parseFolders(raw: string | null): FolderInput[] | undefined {
  let value: unknown;
  try { value = JSON.parse(raw ?? ''); } catch { return; }
  if (!Array.isArray(value) || value.length > 32) return;
  const seen = new Set<string>();
  const result: FolderInput[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return;
    const keys = Object.keys(item);
    const { id, label } = item as Record<string, unknown>;
    if (keys.length !== 2 || typeof id !== 'string' || typeof label !== 'string' || !idPattern.test(id) || seen.has(id) ||
        label.length < 1 || label.length > 60 || /[\p{C}\p{Zl}\p{Zp}]/u.test(label) || label.trim() !== label) return;
    seen.add(id);
    result.push({ id, label });
  }
  return result;
}

class FolderConflict extends Error {}

// Locks the folder, then its attempts. Callers already hold the device.
async function retireFolder(tx: Queryable, id: string) {
  const { rows: [folder] } = await tx.query<{ id: string }>(
    'SELECT id FROM agent_folder WHERE id=$1 AND revoked_at IS NULL FOR UPDATE', [id]);
  if (!folder) return;
  await tx.query(`UPDATE agent_folder SET revoked_at=clock_timestamp() WHERE id=$1`, [id]);
  await tx.query(`SELECT id FROM agent_job WHERE folder_id=$1 AND state IN ('pending','running','cancelling') ORDER BY id FOR UPDATE`, [id]);
  const { rows } = await tx.query<{ session_id: string }>(`
    WITH changed AS (
      UPDATE agent_job SET state='revoked', dispatch_hash=NULL, sequence=sequence+1,
        finished_at=clock_timestamp(), end_reason='folder_revoked'
      WHERE folder_id=$1 AND state IN ('pending','running','cancelling') RETURNING id, sequence
    ) INSERT INTO agent_job_event(session_id,sequence,state,kind,reason)
      SELECT id,sequence,'revoked','state','folder_revoked' FROM changed RETURNING session_id`, [id]);
  await tx.query(`UPDATE approval_request SET decision='invalidated', decided_at=clock_timestamp()
    WHERE decision IS NULL AND attempt_id IN (SELECT id FROM agent_job WHERE folder_id=$1)`, [id]);
  return rows.map(row => row.session_id);
}

// Bridge list: inserts new ids, refuses ids of other devices and retires the missing ones.
export async function syncFolders(db: Database, device: string, folders: FolderInput[]) {
  try {
    return await db.transaction(async tx => {
      const { rows } = await tx.query('SELECT id FROM device WHERE id=$1 AND revoked_at IS NULL FOR UPDATE', [device]);
      if (!rows.length) return;
      for (const folder of folders) {
        await tx.query(`INSERT INTO agent_folder(id,device_id,label) VALUES ($1,$2,$3)
          ON CONFLICT (id) DO UPDATE SET label=excluded.label
          WHERE agent_folder.device_id=excluded.device_id AND agent_folder.revoked_at IS NULL`, [folder.id, device, folder.label]);
      }
      const ids = folders.map(folder => folder.id);
      const { rows: foreign } = await tx.query(
        'SELECT id FROM agent_folder WHERE id = ANY($1::uuid[]) AND device_id<>$2', [ids, device]);
      if (foreign.length) throw new FolderConflict();
      const { rows: [count] } = await tx.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM agent_folder WHERE device_id=$1', [device]);
      if (count.n > maxFoldersPerDevice) throw new FolderConflict();
      const { rows: missing } = await tx.query<{ id: string }>(`
        SELECT id FROM agent_folder WHERE device_id=$1 AND revoked_at IS NULL AND NOT (id = ANY($2::uuid[])) ORDER BY id`, [device, ids]);
      const stopped: string[] = [];
      for (const { id } of missing) stopped.push(...await retireFolder(tx, id) ?? []);
      return { stopped };
    });
  } catch (error) {
    if (error instanceof FolderConflict) return 'conflict' as const;
    throw error;
  }
}

// Owner action. Order: session, device, folder, attempts.
export async function revokeFolder(db: Database, p: Principal, id: string) {
  return db.transaction(async tx => {
    if (!await lockOwner(tx, p)) return;
    const { rows: [target] } = await tx.query<{ device_id: string }>(`
      SELECT f.device_id FROM agent_folder f JOIN device d ON d.id=f.device_id JOIN workspace w ON w.id=d.workspace_id
      WHERE f.id=$1 AND w.id=$2 AND w.owner_id=$3`, [id, p.workspace, p.owner]);
    if (!target) return;
    await tx.query('SELECT id FROM device WHERE id=$1 FOR UPDATE', [target.device_id]);
    return retireFolder(tx, id);
  });
}

export type FolderRow = { id: string; device_id: string; label: string; revoked_at: Date | null };

export async function listFolders(db: Database, workspace: string, owner: string) {
  return (await db.query<FolderRow>(`
    SELECT f.id, f.device_id, f.label, f.revoked_at FROM agent_folder f JOIN device d ON d.id=f.device_id
    JOIN workspace w ON w.id=d.workspace_id WHERE w.id=$1 AND w.owner_id=$2 AND d.revoked_at IS NULL
    ORDER BY f.revoked_at IS NOT NULL, f.label, f.id LIMIT 300`, [workspace, owner])).rows;
}

// Same device and owner, active, and the connection must relay approvals.
export async function usableFolder(tx: Queryable, folder: string, device: string, owner: string, connection: string) {
  const { rows } = await tx.query(`
    SELECT f.id FROM agent_folder f JOIN device d ON d.id=f.device_id JOIN workspace w ON w.id=d.workspace_id
    JOIN agent_connection c ON c.device_id=d.id
    WHERE f.id=$1 AND f.device_id=$2 AND w.owner_id=$3 AND f.revoked_at IS NULL AND d.revoked_at IS NULL
      AND c.id=$4 AND c.owner_id=$3 AND c.capabilities ? 'approval.relay' FOR SHARE OF f`, [folder, device, owner, connection]);
  return rows.length === 1;
}
