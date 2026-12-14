import type { Database, Queryable } from './database.ts';
import { authorizeConnection } from './agent-connections.ts';
import { lockOwner, validJobLink, type Principal } from './device-link.ts';
import { chargeRemote, expireIdleLinks, linkIdleMinutes } from './remote-guard.ts';

// No paths, commands or provider text in permission metadata.
const labels = new Map([['read','Leitura'],['write','Alteração'],['command','Execução']]);
type Target = {device:string; connection:string; attempt:string};
async function running(tx:Queryable,t:Target) {
  if (!await authorizeConnection(tx,t.device,t.connection) || !await validJobLink(tx,t.attempt)) return;
  const result=await tx.query<{device_link_id:string|null;mobile_session_family:string|null}>(`
    SELECT j.device_link_id,l.mobile_session_family FROM agent_job j JOIN agent_connection c ON c.id=j.connection_id
    LEFT JOIN active_device_link l ON l.id=j.device_link_id
    WHERE j.id=$1 AND j.device_id=$2 AND c.id=$3 AND (j.device_link_id IS NULL OR l.id IS NOT NULL) AND j.state='running' AND j.dispatched_at IS NOT NULL
      AND c.capabilities ? 'approval.relay' AND j.expires_at>clock_timestamp() FOR UPDATE OF j`,
  [t.attempt,t.device,t.connection]);
  return result.rows[0];
}

export async function askPermission(db:Database,t:Target,ref:string,kind:string,scope:string) {
  const summary=labels.get(kind);
  if (!summary || !/^[\w-]{1,80}$/.test(ref) || !/^[\w-]{1,80}$/.test(scope)) return;
  return db.transaction(async tx=>{
    if (!await running(tx,t)) return;
    const {rows}=await tx.query<{id:string}>(`
      INSERT INTO approval_request(attempt_id,provider_request,kind,summary,scope,expires_at)
      SELECT id,$2,$3,$4,$5,LEAST(expires_at,clock_timestamp()+interval '45 seconds')
      FROM agent_job WHERE id=$1 AND NOT EXISTS (
        SELECT FROM approval_request WHERE attempt_id=$1 AND delivered_at IS NULL)
        AND (SELECT count(*) FROM approval_request WHERE attempt_id=$1)<16
      ON CONFLICT DO NOTHING RETURNING id`,[t.attempt,ref,kind,summary,scope]);
    return rows[0]?.id;
  });
}

export async function pendingCards(db:Database,p:Principal,chat:string|null=null,attempt:string|null=null) {
  return (await db.query<{id:string;attempt:string;chat:string|null;summary:string;scope:string;adapter:string;model:string;name:string;folder:string|null}>(`
    SELECT r.id,j.id AS attempt,j.chat_id AS chat,r.summary,r.scope,j.adapter,j.model,d.name,f.label AS folder
    FROM approval_request r JOIN agent_job j ON j.id=r.attempt_id
    LEFT JOIN active_device_link l ON l.id=j.device_link_id JOIN device d ON d.id=j.device_id
    LEFT JOIN agent_folder f ON f.id=j.folder_id
    JOIN agent_connection c ON c.id=j.connection_id JOIN session s ON s.account_id=j.owner_id
    WHERE s.token_hash=$1 AND j.owner_id=$2 AND j.workspace_id=$3 AND s.active_workspace=$3
      AND s.expires_at>clock_timestamp() AND (j.device_link_id IS NULL OR l.id IS NOT NULL)
      AND (NOT s.mobile OR (s.family_id=l.mobile_session_family
        AND COALESCE(l.last_used_at,l.approved_at) > clock_timestamp() - make_interval(mins => $6::int)))
      AND c.enabled AND c.revoked_at IS NULL AND c.capabilities ? 'approval.relay'
      AND c.last_seen_at>clock_timestamp()-interval '10 seconds'
      AND ($4::text IS NULL OR j.chat_id::text=$4) AND ($5::text IS NULL OR j.id::text=$5)
      AND j.state='running' AND j.expires_at>clock_timestamp() AND r.decision IS NULL AND r.expires_at>clock_timestamp()
    ORDER BY r.created_at LIMIT 32`,[p.hash,p.owner,p.workspace,chat,attempt,linkIdleMinutes()])).rows;
}

// Viewing the pending cards from the phone counts as use and renews the idle timer.
export async function touchPhone(db:Database,p:Principal) {
  await db.query(`UPDATE device_link l SET last_used_at=clock_timestamp()
    FROM session s WHERE s.token_hash=$1 AND s.mobile AND s.account_id=$2 AND s.active_workspace=$3
      AND l.mobile_session_family=s.family_id AND l.revoked_at IS NULL AND l.approved_at IS NOT NULL
      AND COALESCE(l.last_used_at,l.approved_at) > clock_timestamp() - make_interval(mins => $4::int)`,
  [p.hash,p.owner,p.workspace,linkIdleMinutes()]);
}

export async function decidePermission(db:Database,p:Principal,id:string,attempt:string,choice:string,chat:string|null=null) {
  if (!['allow','deny'].includes(choice)) return;
  return db.transaction(async tx=>{
    const user=await lockOwner(tx,p);
    if (!user) return;
    if (user.mobile) {
      // Session, rate lock, then links. Idle links are retired with their attempts and pending approvals before any decision.
      await chargeRemote(tx,'decision',p);
      await expireIdleLinks(tx,user.family_id);
    }
    const {rows:[target]}=await tx.query<Target>(`
      SELECT device_id AS device,connection_id AS connection,id AS attempt FROM agent_job
      WHERE id=$1 AND workspace_id=$2 AND owner_id=$3
        AND ($4::text IS NULL OR chat_id::text=$4)`,[attempt,p.workspace,p.owner,chat]);
    if (!target) return;
    const link=await running(tx,target);
    if (!link || (user.mobile && user.family_id!==link.mobile_session_family)) return;
    if (user.mobile) await tx.query('UPDATE device_link SET last_used_at=clock_timestamp() WHERE id=$1',[link.device_link_id]);
    const changed=await tx.query(`
      UPDATE approval_request SET decision=$3,decided_at=clock_timestamp(),decided_by_link=$4,decided_by_account=$6
      WHERE id=$1 AND attempt_id=$2 AND decision IS NULL AND expires_at>clock_timestamp()
        AND EXISTS (SELECT FROM session WHERE token_hash=$5 AND expires_at>clock_timestamp())`,
    [id,attempt,choice,user.mobile?link.device_link_id:null,p.hash,user.mobile?null:p.owner]);
    if (changed.affectedRows) return {accepted:true,decision:choice};
    const {rows:[prior]}=await tx.query<{decision:string}>(`
      SELECT decision FROM approval_request WHERE id=$1 AND attempt_id=$2 AND decision IN ('deny','allow')`,[id,attempt]);
    if (prior) return {accepted:false,decision:prior.decision};
  });
}

export async function takePermission(db:Database,t:Target,id:string) {
  return db.transaction(async tx=>{
    if (!await running(tx,t)) return;
    const {rows:[row]}=await tx.query<{decision:string|null}>(`
      UPDATE approval_request SET delivered_at=CASE WHEN decision IS NOT NULL THEN clock_timestamp() END
      WHERE id=$1 AND attempt_id=$2 AND delivered_at IS NULL AND expires_at>clock_timestamp()
        AND decision IS DISTINCT FROM 'invalidated' RETURNING decision`,[id,t.attempt]);
    return row?.decision;
  });
}

// Lets the route tell another account's attempt (404) from a late or repeated decision (409).
export async function ownsAttempt(db:Database,p:Principal,attempt:string) {
  const {rows}=await db.query(`SELECT id FROM agent_job WHERE id=$1 AND owner_id=$2 AND workspace_id=$3`,[attempt,p.owner,p.workspace]);
  return rows.length===1;
}
