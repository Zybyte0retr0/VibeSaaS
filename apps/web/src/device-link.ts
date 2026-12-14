import { randomBytes } from 'node:crypto';
import { hashToken } from './auth.ts';
import { invalidate } from './workspace-events.ts';
import type { Database, Queryable } from './database.ts';
import { linkIdleMinutes } from './remote-guard.ts';

export type Principal = { owner:string; workspace:string; hash:string };
export async function lockOwner(tx:Queryable, p:Principal) {
  const result = await tx.query<{family_id:string; mobile:boolean; scope_version:string}>(`
    SELECT s.family_id,s.mobile,s.scope_version FROM session s JOIN workspace w ON w.id=s.active_workspace
    WHERE s.token_hash=$1 AND s.account_id=$2 AND w.id=$3 AND w.owner_id=$2
      AND s.expires_at>clock_timestamp() FOR UPDATE OF s`,[p.hash,p.owner,p.workspace]);
  return result.rows[0];
}

export async function issueLink(db:Database,p:Principal,device:string) {
  const code = randomBytes(12).toString('hex').toUpperCase();
  return db.transaction(async tx => {
    const user = await lockOwner(tx,p);
    if (!user || user.mobile) return;
    const locked = await tx.query('SELECT id FROM device WHERE id=$1 AND workspace_id=$2 AND revoked_at IS NULL FOR UPDATE',[device,p.workspace]);
    if (!locked.rows.length) return;
    await tx.query('DELETE FROM device_link_code WHERE desktop_device_id=$1 OR expires_at<=now()',[device]);
    const result = await tx.query<{expires_at:Date}>(`
      INSERT INTO device_link_code(hash,owner_id,workspace_id,desktop_device_id)
      VALUES ($1,$2,$3,$4) RETURNING expires_at`,[hashToken(code),p.owner,p.workspace,device]);
    return { code, expires:result.rows[0].expires_at.getTime() };
  });
}

export async function redeemLink(db:Database,p:Principal,raw:string,label:string) {
  const code = raw.replace(/[ -]/g,'').toUpperCase();
  if (!/^[0-9A-F]{24}$/.test(code) || !/^[\p{L}\p{N} ._-]{1,40}$/u.test(label.trim())) return;
  return db.transaction(async tx => {
    const user = await lockOwner(tx,p);
    if (!user) return;
    const { rows:[device] } = await tx.query<{id:string}>(`
      SELECT d.id FROM device d JOIN device_link_code c ON c.desktop_device_id=d.id
      WHERE c.hash=$1 AND c.workspace_id=$2 AND c.owner_id=$3 AND d.revoked_at IS NULL
      FOR UPDATE OF d`,[hashToken(code),p.workspace,p.owner]);
    if (!device) return;
    await tx.query(`UPDATE device_link SET revoked_at=now() WHERE mobile_session_family=$1
      AND approved_at IS NULL AND revoked_at IS NULL AND expires_at<=clock_timestamp()`,[user.family_id]);
    const result = await tx.query<{id:string}>(`
      WITH used AS (
        UPDATE device_link_code SET used_at=clock_timestamp()
        WHERE hash=$1 AND used_at IS NULL AND expires_at>clock_timestamp()
          AND NOT EXISTS (SELECT FROM device_link WHERE desktop_device_id=$2 AND mobile_session_family=$3 AND revoked_at IS NULL)
        RETURNING owner_id,workspace_id,desktop_device_id,expires_at
      ) INSERT INTO device_link(owner_id,workspace_id,desktop_device_id,expires_at,mobile_session_family,label)
        SELECT owner_id,workspace_id,desktop_device_id,expires_at,$3,$4 FROM used RETURNING id`,
    [hashToken(code),device.id,user.family_id,label.trim()]);
    if (!result.rows.length) return;
    await tx.query('UPDATE session SET mobile=true, scope_version=gen_random_uuid() WHERE family_id=$1',[user.family_id]);
    await invalidate(tx,user.scope_version);
    return result.rows[0].id;
  });
}

export async function pendingLink(db:Database,device:string) {
  return (await db.query<{id:string;label:string}>(`
    SELECT id,label FROM device_link WHERE desktop_device_id=$1 AND revoked_at IS NULL
      AND approved_at IS NULL AND expires_at>clock_timestamp() ORDER BY expires_at LIMIT 1`,[device])).rows[0];
}

export async function confirmLink(db:Database,device:string,id:string,allow:boolean) {
  return db.transaction(async tx => {
    if (!(await tx.query('SELECT id FROM device WHERE id=$1 AND revoked_at IS NULL FOR UPDATE',[device])).rows.length) return false;
    const result = await tx.query(`
      UPDATE device_link l SET approved_at=CASE WHEN $3 THEN clock_timestamp() END,
        revoked_at=CASE WHEN NOT $3 THEN clock_timestamp() END
      WHERE l.id=$1 AND l.desktop_device_id=$2 AND approved_at IS NULL AND l.revoked_at IS NULL
        AND l.expires_at>clock_timestamp() AND EXISTS (SELECT FROM session s WHERE s.family_id=l.mobile_session_family
          AND s.active_workspace=l.workspace_id AND s.account_id=l.owner_id AND s.expires_at>clock_timestamp())`,[id,device,allow]);
    return result.affectedRows===1;
  });
}

export async function revokeLink(db:Database,p:Principal,id:string) {
  return db.transaction(async tx => {
    const user = await lockOwner(tx,p);
    if (!user) return;
    const result = await tx.query(`
      UPDATE device_link SET revoked_at=clock_timestamp() WHERE id=$1 AND owner_id=$2 AND workspace_id=$3
        AND revoked_at IS NULL AND (NOT $4 OR mobile_session_family=$5)`,[id,p.owner,p.workspace,user.mobile,user.family_id]);
    if (!result.affectedRows) return;
    return stopLinkedJobs(tx,id);
  });
}

export async function linkedDevices(db:Database,p:Principal) {
  return (await db.query<{id:string;name:string;label:string;desktop_device_id:string;active:boolean}>(`
    SELECT l.id,d.name,l.label,d.id AS desktop_device_id,l.approved_at IS NOT NULL AS active
    FROM device_link l JOIN device d ON d.id=l.desktop_device_id
    JOIN session s ON s.family_id=l.mobile_session_family JOIN session viewer ON viewer.account_id=l.owner_id
    WHERE viewer.token_hash=$1 AND viewer.expires_at>clock_timestamp() AND l.owner_id=$2 AND l.workspace_id=$3
      AND (NOT viewer.mobile OR viewer.family_id=l.mobile_session_family) AND d.revoked_at IS NULL
      AND s.active_workspace=l.workspace_id AND s.expires_at>clock_timestamp() AND l.revoked_at IS NULL
      AND (l.approved_at IS NOT NULL OR l.expires_at>clock_timestamp()) ORDER BY d.name,l.id`,
  [p.hash,p.owner,p.workspace])).rows;
}

export async function stopLinkedJobs(tx:Queryable,id:string) {
  const {rows} = await tx.query<{session_id:string}>(`
    WITH changed AS (
      UPDATE agent_job SET state='revoked', dispatch_hash=NULL, sequence=sequence+1,
        finished_at=clock_timestamp(), end_reason='link_revoked'
      WHERE device_link_id=$1 AND state IN ('pending','running','cancelling')
      RETURNING id,sequence
    ) INSERT INTO agent_job_event(session_id,sequence,state,kind,reason)
      SELECT id,sequence,'revoked','state','link_revoked' FROM changed RETURNING session_id`,[id]);
  await tx.query(`UPDATE approval_request SET decision='invalidated',decided_at=clock_timestamp()
    WHERE decision IS NULL AND attempt_id IN (SELECT id FROM agent_job WHERE device_link_id=$1)`,[id]);
  await invalidate(tx,id);
  return rows.map(row=>row.session_id);
}

export async function retireLinks(tx:Queryable, target:{sessionHash:string}|{device:string}) {
  const {rows} = 'device' in target
    ? await tx.query<{id:string}>(`
        UPDATE device_link SET revoked_at=clock_timestamp()
        WHERE revoked_at IS NULL AND desktop_device_id=$1 RETURNING id`,[target.device])
    : await tx.query<{id:string}>(`
        UPDATE device_link SET revoked_at=clock_timestamp() WHERE revoked_at IS NULL
          AND mobile_session_family=(SELECT family_id FROM session WHERE token_hash=$1)
        RETURNING id`,[target.sessionHash]);
  const stopped:string[]=[];
  for (const row of rows) stopped.push(...await stopLinkedJobs(tx,row.id));
  return stopped;
}

// Serialize dispatch and event writes with link retirement, even across server instances.
export async function validJobLink(tx:Queryable,attempt:string) {
  const {rows:[job]} = await tx.query<{device_link_id:string|null}>(
    'SELECT device_link_id FROM agent_job WHERE id=$1',[attempt]);
  if (!job) return false;
  if (!job.device_link_id) return true;
  const locked=await tx.query(`SELECT id FROM device_link WHERE id=$1 AND revoked_at IS NULL
    AND COALESCE(last_used_at,approved_at) > clock_timestamp() - make_interval(mins => $2::int) FOR SHARE`,
  [job.device_link_id,linkIdleMinutes()]);
  return !!locked.rows.length && !!(await tx.query('SELECT id FROM active_device_link WHERE id=$1',[job.device_link_id])).rows.length;
}
