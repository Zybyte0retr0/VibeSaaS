import { ensureAgentChat } from './agent-chats.ts';
import { lockSession, denyConflict } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';

export async function announce(db: Database, device: string, fields: URLSearchParams, verifiedRelays:ReadonlySet<string>=new Set(), verifiedNative:ReadonlySet<string>=new Set()) {
  const get = (name: string) => fields.get(name) ?? '';
  const adapter = get('adapter');
  const requested = get('capabilities').split(',');
  const model = get('model');
  const label = get('instance');
  const auth = get('auth');
  // Unverified optional capabilities are dropped, never fatal: plain text mode must keep working.
  const key = adapter + '@' + get('version');
  const capabilities = requested.filter(c => c === 'approval.relay' ? verifiedRelays.has(key) :
    c === 'session.resume' || c === 'cancel.confirm' ? adapter !== 'ollama' && verifiedNative.has(key) : true);
  if (get('contractVersion') !== '3' || !['ollama','claude-code','codex'].includes(adapter) ||
      !/^[\w.-]{1,40}$/.test(label) || !/^[\w.+-]{1,40}$/.test(get('version')) ||
      !/^[\w][\w./:-]{0,99}$/.test(model) || model.toLowerCase().endsWith('-cloud') ||
      !['ok','missing','unknown'].includes(auth) || !requested.includes('detect') ||
      new Set(requested).size !== requested.length ||
      requested.some(c => !['detect','auth.status','chat.text','cancel','models.list','approval.relay','limit.read','session.resume','cancel.confirm'].includes(c)) ||
      (adapter === 'ollama' ? !capabilities.includes('models.list') || auth !== 'unknown' :
        capabilities.includes('chat.text') && (!capabilities.includes('auth.status') || auth !== 'ok'))) return;
  return db.transaction(async tx => {
    const { rows: [owner] } = await tx.query<{owner_id:string}>(`
      SELECT w.owner_id FROM device d JOIN workspace w ON d.workspace_id=w.id
      WHERE d.id=$1 AND d.revoked_at IS NULL FOR UPDATE OF d`, [device]);
    if (!owner) return;
    const { rows: [row] } = await tx.query<{id:string}>(`
      INSERT INTO agent_connection(owner_id,device_id,adapter_id,instance_label,model,version,contract_version,capabilities,auth_state)
      SELECT $1,$2,$3,$4,$5,$6,3,$7::jsonb,$8
      WHERE (SELECT count(*) FROM agent_connection WHERE device_id=$2)<32
         OR EXISTS (SELECT 1 FROM agent_connection WHERE device_id=$2 AND adapter_id=$3 AND instance_label=$4)
      ON CONFLICT(device_id,adapter_id,instance_label) DO UPDATE SET
        version=excluded.version, capabilities=excluded.capabilities, auth_state=excluded.auth_state, last_seen_at=clock_timestamp()
      WHERE agent_connection.model=excluded.model AND agent_connection.owner_id=excluded.owner_id
        AND agent_connection.revoked_at IS NULL RETURNING id`,
    [owner.owner_id,device,adapter,label,model,get('version'),JSON.stringify(capabilities),auth]);
    if (row) await ensureAgentChat(tx, owner.owner_id, row.id);
    return row?.id;
  });
}

// All v3 writes serialize on the device, then the connection, then the job.
export async function authorizeConnection(tx: Queryable, device: string, connection: string | null, model?: string) {
  if (connection === null) return true;
  const { rows } = await tx.query(`SELECT id FROM device WHERE id=$1 AND revoked_at IS NULL FOR UPDATE`, [device]);
  if (!rows.length) return false;
  const allowed = await tx.query(`
    SELECT c.id FROM agent_connection c JOIN device d ON d.id=c.device_id
    JOIN workspace w ON w.id=d.workspace_id AND w.owner_id=c.owner_id
    WHERE c.device_id=$1 AND c.id=$2 AND ($3::text IS NULL OR c.model=$3) AND c.enabled AND c.revoked_at IS NULL
      AND c.last_seen_at > clock_timestamp() - interval '10 seconds'
      AND c.capabilities ? 'chat.text'
      AND (c.adapter_id = 'ollama' OR (c.auth_state = 'ok' AND c.capabilities ? 'auth.status'))
    FOR UPDATE OF c`, [device,connection,model ?? null]);
  return Boolean(allowed.rows.length);
}

export async function manageConnection(db: Database, owner: string, workspace: string, id: string, action: string, sessionHash:string) {
  if (!['connect','disconnect','revoke'].includes(action)) return;
  return db.transaction(async tx => {
    if (!await lockSession(tx,owner,sessionHash,workspace)) return;
    const device = await tx.query(`SELECT d.id FROM device d JOIN workspace w ON w.id=d.workspace_id
      JOIN agent_connection c ON c.device_id=d.id WHERE c.id=$1 AND c.owner_id=$2 AND w.owner_id=$2
      AND w.id=$3 AND d.revoked_at IS NULL FOR UPDATE OF d`, [id,owner,workspace]);
    if (!device.rows.length || !await lockSession(tx,owner,sessionHash,workspace)) return;
    const updated = await tx.query(`UPDATE agent_connection SET enabled=$2,
      revoked_at=CASE WHEN $3 THEN clock_timestamp() END WHERE id=$1 AND revoked_at IS NULL
      AND (NOT $2 OR (last_seen_at > clock_timestamp()-interval '10 seconds' AND capabilities ? 'chat.text'))`,
    [id,action==='connect',action==='revoke']);
    if (!updated.affectedRows) return;
    if (action==='connect') return [];
    await tx.query('UPDATE limit_meter SET reminder_requested=false WHERE connection_id=$1 AND reminder_requested',[id]);
    const result = await tx.query<{session_id:string}>(`
      WITH stopped AS (
        UPDATE agent_job SET state='revoked', sequence=sequence+1, dispatch_hash=NULL,
          finished_at=now(), end_reason='connection_revoked'
        WHERE connection_id=$1 AND state IN ('pending','running','cancelling') RETURNING id,sequence
      ) INSERT INTO agent_job_event(session_id,sequence,state,kind,reason)
        SELECT id,sequence,'revoked','state','connection_revoked' FROM stopped RETURNING session_id`, [id]);
    return result.rows.map(row => row.session_id);
  }).catch(denyConflict(undefined));
}

export type Connection = {
  id:string; device_id:string; adapter_id:string; model:string; version:string; instance_label:string;
  auth_state:'ok'|'missing'|'unknown'; capabilities:string[]; enabled:boolean; revoked_at:Date|null;
  ready:boolean; online:boolean; chat_id:string; busy:boolean;
};

export async function listConnections(db:Database, owner:string, workspace:string) {
  const { rows } = await db.query<Connection>(`
    SELECT c.*, chat.id AS chat_id, EXISTS (
      SELECT FROM agent_job j WHERE j.connection_id=c.id AND j.state IN ('pending','running','cancelling')
    ) AS busy, (c.enabled AND c.revoked_at IS NULL
      AND c.last_seen_at > clock_timestamp() - interval '10 seconds'
      AND c.capabilities ? 'chat.text'
      AND (c.adapter_id = 'ollama' OR (c.auth_state = 'ok' AND c.capabilities ? 'auth.status'))) AS ready,
      c.last_seen_at > clock_timestamp() - interval '10 seconds' AS online
    FROM agent_connection c JOIN device d ON d.id=c.device_id JOIN workspace w ON w.id=d.workspace_id
    JOIN agent_chat chat ON chat.connection_id=c.id AND chat.owner_id=c.owner_id
    WHERE w.owner_id=$1 AND c.owner_id=$1 AND w.id=$2 AND d.revoked_at IS NULL
    ORDER BY c.adapter_id, c.instance_label`, [owner,workspace]);
  return rows;
}
