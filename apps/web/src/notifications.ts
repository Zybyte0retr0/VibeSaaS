import { denyConflict, lockSession } from './access-lock.ts';
import type { Database } from './database.ts';

export type NotificationPreferences = {
  limitNotices:boolean;
  agentDone:boolean;
  mentions:boolean;
  feeds:boolean;
};

export function parsePreferences(fields:URLSearchParams):NotificationPreferences | undefined {
  const names=['limitNotices','agentDone','mentions','feeds'] as const;
  if (fields.size!==names.length || names.some(name=>!['true','false'].includes(fields.get(name) ?? ''))) return;
  return {
    limitNotices:fields.get('limitNotices')==='true',
    agentDone:fields.get('agentDone')==='true',
    mentions:fields.get('mentions')==='true',
    feeds:fields.get('feeds')==='true'
  };
}

export async function notificationPreferences(db:Database,owner:string,hash:string) {
  const {rows:[preferences]}=await db.query<NotificationPreferences>(`
    SELECT p.limit_notices AS "limitNotices", p.agent_done AS "agentDone", p.mentions, p.feeds
    FROM notification_pref p JOIN session s ON s.account_id=p.account_id
    WHERE p.account_id=$1 AND s.token_hash=$2 AND s.expires_at>clock_timestamp()
  `,[owner,hash]);
  return preferences;
}

export async function savePreferences(db:Database,owner:string,hash:string,values:NotificationPreferences) {
  return db.transaction(async tx=>{
    if (!await lockSession(tx,owner,hash)) return false;
    await tx.query('SELECT account_id FROM notification_pref WHERE account_id=$1 FOR UPDATE',[owner]);
    const result=await tx.query(`
      UPDATE notification_pref SET limit_notices=$3,agent_done=$4,mentions=$5,feeds=$6
      WHERE account_id=$1 AND EXISTS (
        SELECT 1 FROM session WHERE account_id=$1 AND token_hash=$2 AND expires_at>clock_timestamp()
      )
    `,[owner,hash,values.limitNotices,values.agentDone,values.mentions,values.feeds]);
    return result.affectedRows===1;
  }).catch(denyConflict(false));
}
