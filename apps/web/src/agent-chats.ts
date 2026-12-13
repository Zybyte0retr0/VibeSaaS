import type { Database, Queryable } from './database.ts';
import { lockOwner, type Principal } from './device-link.ts';
import { denyConflict } from './access-lock.ts';

export const agentChatMigration = {
  version: 1014,
  sql: `
    ALTER TABLE agent_connection ADD UNIQUE (id, owner_id);
    CREATE TABLE agent_chat (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL,
      connection_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      keep_history boolean NOT NULL DEFAULT false,
      retention_days smallint,
      CHECK ((NOT keep_history AND retention_days IS NULL) OR
             (keep_history AND retention_days IS NOT NULL AND retention_days IN (7, 30, 90))),
      FOREIGN KEY (connection_id, owner_id) REFERENCES agent_connection(id, owner_id) ON DELETE CASCADE,
      UNIQUE (owner_id, connection_id),
      UNIQUE (id, owner_id, connection_id)
    );
    INSERT INTO agent_chat (owner_id, connection_id) SELECT owner_id, id FROM agent_connection;

    ALTER TABLE agent_job ADD COLUMN chat_id uuid,
      ADD CHECK (chat_id IS NULL OR connection_id IS NOT NULL),
      ADD FOREIGN KEY (chat_id, owner_id, connection_id) REFERENCES agent_chat(id, owner_id, connection_id);

    -- A limpeza da auditoria de sete dias não controla a retenção das mensagens.
    CREATE TABLE agent_chat_message (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      chat_id uuid NOT NULL REFERENCES agent_chat(id) ON DELETE CASCADE,
      attempt_id uuid NOT NULL,
      role text NOT NULL CHECK (role IN ('user', 'assistant')),
      body text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
      UNIQUE (chat_id, attempt_id, role)
    );
    CREATE INDEX agent_chat_message_expiry ON agent_chat_message(expires_at);
  `
} as const;

// Called under the device and connection locks, including repeated announcements.
export async function ensureAgentChat(tx: Queryable, owner: string, connection: string) {
  await tx.query(`
    INSERT INTO agent_chat (owner_id, connection_id) VALUES ($1, $2)
    ON CONFLICT (owner_id, connection_id) DO NOTHING
  `, [owner, connection]);
}

type Policy = { id:string; retention_days:number|null };
type StoredMessage = { attempt_id:string; role:'user'|'assistant'; body:string; created_at:Date; expires_at:Date };

// Match the gateway order: session, device, connection, link, chat.
// A desktop owner may erase a disconnected chat, never enable it or read it.
async function lockChat(tx:Queryable, p:Principal, chat:string, erase=false) {
  const user = await lockOwner(tx,p);
  if (!user) return;
  const {rows:[device]} = await tx.query<{id:string}>(`
    SELECT d.id FROM device d JOIN agent_connection c ON c.device_id=d.id
    JOIN agent_chat h ON h.connection_id=c.id
    WHERE h.id::text=$1 AND h.owner_id=$2 AND d.workspace_id=$3
      AND ($4 OR (d.revoked_at IS NULL AND c.enabled AND c.revoked_at IS NULL))
    FOR SHARE OF d,c`,[chat,p.owner,p.workspace,erase && !user.mobile]);
  if (!device) return;
  if (user.mobile) {
    const link = await tx.query(`
      SELECT id FROM device_link WHERE desktop_device_id=$1 AND mobile_session_family=$2
        AND owner_id=$3 AND workspace_id=$4 AND revoked_at IS NULL AND approved_at IS NOT NULL
        AND expires_at>clock_timestamp() FOR SHARE`,[device.id,user.family_id,p.owner,p.workspace]);
    if (!link.rows.length) return;
  }
  const {rows:[policy]} = await tx.query<Policy>(`
    SELECT id,retention_days FROM agent_chat WHERE id=$1 AND owner_id=$2 FOR UPDATE`,[chat,p.owner]);
  if (!await lockOwner(tx,p)) return;
  if (user.mobile && !(await tx.query(`
    SELECT id FROM active_device_link WHERE desktop_device_id=$1 AND mobile_session_family=$2
  `,[device.id,user.family_id])).rows.length) return;
  return policy;
}

export async function setRetention(db:Database,p:Principal,chat:string,days:number|null) {
  if (days !== null && ![7,30,90].includes(days)) return false;
  return db.transaction(async tx => {
    if (!await lockChat(tx,p,chat,days===null)) return false;
    await tx.query('UPDATE agent_chat SET keep_history=$2, retention_days=$3 WHERE id=$1',
      [chat,days!==null,days]);
    if (days===null) await tx.query('DELETE FROM agent_chat_message WHERE chat_id=$1',[chat]);
    return true;
  }).catch(denyConflict(false));
}

export async function readChat(db:Database,p:Principal,chat:string) {
  return db.transaction(async tx => {
    const policy = await lockChat(tx,p,chat);
    if (!policy) return;
    const messages = policy.retention_days === null ? [] : (await tx.query<StoredMessage>(`
      SELECT attempt_id,role,body,created_at,expires_at FROM agent_chat_message
      WHERE chat_id=$1 AND expires_at>clock_timestamp()
      ORDER BY created_at DESC,id DESC LIMIT 50`,[chat])).rows.reverse();
    return {...policy,messages};
  }).catch(denyConflict(undefined));
}

export async function purgeChatBatch(db:Queryable) {
  const result = await db.query(`
    DELETE FROM agent_chat_message WHERE id IN (
      SELECT id FROM agent_chat_message WHERE expires_at<=now()
      ORDER BY expires_at LIMIT 500 FOR UPDATE SKIP LOCKED
    )`);
  return result.affectedRows ?? 0;
}

// Called only inside the transaction that created the attempt, never on replay.
export async function storeSend(tx:Queryable, attempt:string, prompt:string, hash:string) {
  const {rows:[policy]} = await tx.query<{id:string; retention_days:number|null; scope_version:string}>(`
    SELECT h.id,h.retention_days,s.scope_version FROM agent_job j
    JOIN agent_chat h ON h.id=j.chat_id
    JOIN session s ON s.account_id=j.owner_id AND s.active_workspace=j.workspace_id
    WHERE j.id=$1 AND s.token_hash=$2 AND s.expires_at>clock_timestamp()
    FOR UPDATE OF h`,[attempt,hash]);
  if (!policy?.retention_days) return;
  await tx.query(`
    INSERT INTO agent_chat_message(chat_id,attempt_id,role,body,expires_at)
    VALUES ($1,$2,'user',$3,now()+$4::int*interval '1 day')
  `,[policy.id,attempt,prompt,policy.retention_days]);
  return policy.scope_version;
}

// Lock first, then read consent in a fresh statement after any concurrent erase.
export async function storeResponse(tx:Queryable, attempt:string, scope:string, body:string) {
  if (!body) return;
  await tx.query(`
    SELECT h.id FROM agent_chat h JOIN agent_job j ON h.id=j.chat_id
    WHERE j.id=$1 FOR UPDATE OF h`,[attempt]);
  await tx.query(`
    INSERT INTO agent_chat_message(chat_id,attempt_id,role,body,expires_at)
    SELECT h.id,j.id,'assistant',$3,m.expires_at FROM agent_job j
    JOIN agent_chat h ON h.id=j.chat_id AND h.keep_history
    JOIN agent_chat_message m ON m.chat_id=h.id AND m.attempt_id=j.id AND m.role='user'
    JOIN session s ON s.account_id=j.owner_id AND s.active_workspace=j.workspace_id
    WHERE j.id=$1 AND j.state='completed' AND j.output_bytes=octet_length($3::text)
      AND s.scope_version=$2 AND s.expires_at>clock_timestamp() AND m.expires_at>clock_timestamp()
      AND (NOT s.mobile OR EXISTS (SELECT FROM active_device_link
        WHERE id=j.device_link_id AND mobile_session_family=s.family_id))
    ON CONFLICT (chat_id,attempt_id,role) DO NOTHING
  `,[attempt,scope,body]);
}
