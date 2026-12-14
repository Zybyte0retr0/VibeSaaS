import { lockSession, denyConflict } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';

export type Notice = { id:string; device:string; kind:'confirmed'|'estimated'; provider:string; model:string; at:number; unread:boolean };
type Source = {id:string; owner_id:string; model:string; adapter_id:string; version:string};
type Meter = {cycle:string; state:string; observation_seq:string; observed_at:Date};

function positive(value:string|null) {
  return value && /^[1-9][0-9]{0,15}$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : 0;
}

async function insertNotice(tx:Queryable,source:Source,cycle:number,kind:'confirmed'|'estimated') {
  // Queue one push per active subscription in the same transaction; the worker revalidates before sending.
  await tx.query(`
    WITH notice AS (
      INSERT INTO limit_notice(owner_id,connection_id,model,cycle,kind)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id, owner_id
    )
    INSERT INTO notification_delivery(notice_id,subscription_id,account_id)
    SELECT n.id, p.id, n.owner_id FROM notice n
    JOIN push_subscription p ON p.account_id=n.owner_id AND p.revoked_at IS NULL
    JOIN notification_pref f ON f.account_id=n.owner_id AND f.limit_notices
  `,[source.owner_id,source.id,source.model,cycle,kind]);
}

// No real quota sources are enabled until their contracts have been verified.
export class AgentNotices {
  constructor(private db:Database,private verified:ReadonlySet<string>=new Set()) {}

  // Match disconnect order. A scheduled reminder can fire while the Bridge is offline.
  private async lockSource(tx:Queryable,device:string,connection:string,live=false) {
    const locked=await tx.query('SELECT id FROM device WHERE id=$1 AND revoked_at IS NULL FOR UPDATE',[device]);
    if (!locked.rows.length) return;
    const {rows:[source]}=await tx.query<Source>(`
      SELECT c.id,c.owner_id,c.model,c.adapter_id,c.version FROM agent_connection c
      JOIN device d ON d.id=c.device_id JOIN workspace w ON w.id=d.workspace_id AND w.owner_id=c.owner_id
      WHERE c.id::text=$1 AND d.id=$2 AND c.enabled AND c.revoked_at IS NULL
        AND c.capabilities ? 'limit.read' AND c.auth_state='ok'
        AND (NOT $3::boolean OR c.last_seen_at>clock_timestamp()-interval '10 seconds') FOR UPDATE OF c
    `,[connection,device,live]);
    if (source && this.verified.has(source.adapter_id+'@'+source.version)) return source;
  }

  async report(device:string,fields:URLSearchParams,now=Date.now()) {
    const connection=fields.get('connection');
    const state=fields.get('state');
    const cycle=positive(fields.get('cycle'));
    const sequence=positive(fields.get('sequence'));
    const observed=positive(fields.get('observedAt'));
    const reset=positive(fields.get('resetAt'));
    if (!connection || !cycle || !sequence || !observed || observed>now || observed<now-60000 ||
        (state!=='limited' && state!=='available') || fields.size!==(fields.has('resetAt') ? 6 : 5) ||
        (fields.has('resetAt') && (state!=='limited' || reset<=observed || reset>observed+90*86400000))) return false;
    return this.db.transaction(async tx=>{
      const source=await this.lockSource(tx,device,connection,true);
      if (!source) return false;
      const {rows:[prior]}=await tx.query<Meter>(`
        SELECT cycle,state,observation_seq,observed_at FROM limit_meter
        WHERE connection_id=$1 AND model=$2 FOR UPDATE`,[source.id,source.model]);
      const same=prior && Number(prior.cycle)===cycle;
      if (prior && (cycle<Number(prior.cycle) || observed<=prior.observed_at.getTime() ||
          (same && (sequence<=Number(prior.observation_seq) || (prior.state==='available' && state==='limited'))))) return false;
      await tx.query(`
        INSERT INTO limit_meter(connection_id,owner_id,model,cycle,state,observation_seq,observed_at,reset_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT(connection_id,model) DO UPDATE SET
          cycle=excluded.cycle,state=excluded.state,observation_seq=excluded.observation_seq,
          observed_at=excluded.observed_at,reset_at=excluded.reset_at,
          reminder_requested=limit_meter.reminder_requested AND limit_meter.cycle=excluded.cycle
            AND excluded.state='limited' AND excluded.reset_at IS NOT NULL AND limit_meter.reset_at=excluded.reset_at
      `,[source.id,source.owner_id,source.model,cycle,state,sequence,new Date(observed),reset ? new Date(reset) : null]);
      if (same && prior.state==='limited' && state==='available') await insertNotice(tx,source,cycle,'confirmed');
      return true;
    });
  }

  async remind(owner:string,hash:string,fields:URLSearchParams,now=Date.now()) {
    const connection=fields.get('connection');
    const model=fields.get('model');
    const cycle=positive(fields.get('cycle'));
    const reset=positive(fields.get('resetAt'));
    const enabled=fields.get('enabled');
    if (fields.size!==5 || !connection || !model || !cycle || !reset || reset>8640000000000000 ||
        (enabled!=='true' && enabled!=='false')) return false;
    return this.db.transaction(async tx=>{
      if (!await lockSession(tx,owner,hash)) return false;
      const {rows:[target]}=await tx.query<{device_id:string}>(`
        SELECT device_id FROM agent_connection WHERE id::text=$1 AND owner_id=$2 AND model=$3
      `,[connection,owner,model]);
      if (!target) return false;
      const source=await this.lockSource(tx,target.device_id,connection);
      if (!source || source.owner_id!==owner || !await lockSession(tx,owner,hash)) return false;
      // The supplied time only identifies the displayed estimate. Never set reset_at from the browser.
      const result=await tx.query(`
        UPDATE limit_meter m SET reminder_requested=$6
        WHERE connection_id=$1 AND owner_id=$2 AND model=$3 AND cycle=$4 AND state='limited'
          AND reset_at=$5 AND (NOT $6 OR reset_at>$7)
          AND NOT EXISTS (SELECT 1 FROM limit_notice n WHERE n.connection_id=m.connection_id
            AND n.model=m.model AND n.cycle=m.cycle AND n.kind='estimated')
      `,[connection,owner,model,cycle,new Date(reset),enabled==='true',new Date(now)]);
      return !!result.affectedRows;
    }).catch(denyConflict(false));
  }

  async sweep(now=Date.now()) {
    const {rows}=await this.db.query<{device_id:string;connection_id:string;cycle:string}>(`
      SELECT c.device_id,m.connection_id,m.cycle FROM limit_meter m
      JOIN agent_connection c ON c.id=m.connection_id
      WHERE m.reminder_requested AND m.reset_at<=$1 ORDER BY m.reset_at,m.connection_id LIMIT 20
    `,[new Date(now)]);
    for (const row of rows) {
      await this.db.transaction(async tx=>{
        const source=await this.lockSource(tx,row.device_id,row.connection_id);
        const claimed=await tx.query(`
          UPDATE limit_meter SET reminder_requested=false
          WHERE connection_id=$1 AND cycle=$2 AND state='limited' AND reminder_requested AND reset_at<=$3
        `,[row.connection_id,row.cycle,new Date(now)]);
        if (source && claimed.affectedRows) await insertNotice(tx,source,Number(row.cycle),'estimated');
      });
    }
  }

  private async reminders(owner:string) {
    const {rows}=await this.db.query<Omit<Source,'owner_id'> & {device:string;cycle:string;reset_at:Date;requested:boolean}>(`
      SELECT c.id,c.adapter_id,c.version,c.model,d.name AS device,m.cycle,m.reset_at,m.reminder_requested AS requested
      FROM limit_meter m JOIN agent_connection c ON c.id=m.connection_id JOIN device d ON d.id=c.device_id
      JOIN workspace w ON w.id=d.workspace_id AND w.owner_id=c.owner_id
      WHERE m.owner_id=$1 AND c.enabled AND c.revoked_at IS NULL AND d.revoked_at IS NULL
        AND c.capabilities ? 'limit.read' AND c.auth_state='ok' AND m.state='limited'
        AND (m.reset_at>clock_timestamp() OR m.reminder_requested)
        AND NOT EXISTS (SELECT 1 FROM limit_notice n WHERE n.connection_id=m.connection_id
          AND n.model=m.model AND n.cycle=m.cycle AND n.kind='estimated')
      ORDER BY m.reset_at,c.id
    `,[owner]);
    return rows.filter(c=>this.verified.has(c.adapter_id+'@'+c.version))
      .map(({id,adapter_id,model,device,cycle,reset_at,requested})=>({
        connection:id,provider:adapter_id,model,device,cycle:String(cycle),resetAt:reset_at.getTime(),requested
      }));
  }

  async page(owner:string,cursor:string|null=null) {
    const {rows}=await this.db.query<Notice & {created_at:Date}>(`
      SELECT n.id,d.name AS device,c.adapter_id AS provider,n.model,n.kind,n.created_at,n.read_at IS NULL AS unread
      FROM limit_notice n JOIN agent_connection c ON c.id=n.connection_id JOIN device d ON d.id=c.device_id
      WHERE n.owner_id=$1 AND d.revoked_at IS NULL AND c.revoked_at IS NULL
        AND ($2::text IS NULL OR (n.created_at,n.id) < (
          SELECT created_at,id FROM limit_notice WHERE owner_id=$1 AND id::text=$2))
      ORDER BY n.created_at DESC,n.id DESC LIMIT 21`,[owner,cursor]);
    const {rows:[{unread}]}=await this.db.query<{unread:number}>(`
      SELECT count(*)::int AS unread FROM limit_notice n JOIN agent_connection c ON c.id=n.connection_id
      JOIN device d ON d.id=c.device_id WHERE n.owner_id=$1 AND n.read_at IS NULL
        AND d.revoked_at IS NULL AND c.revoked_at IS NULL`,[owner]);
    const items=rows.slice(0,20).map(({created_at,...row})=>({...row,at:created_at.getTime()}));
    return {items,unread,reminders:await this.reminders(owner),next:rows.length>20 ? items[19].id : null};
  }

  async list(owner:string) {
    return (await this.page(owner)).items;
  }

  async read(owner:string,id:string,hash:string) {
    return this.db.transaction(async tx=>{
      if (!await lockSession(tx,owner,hash)) return false;
      const result=await tx.query(`
        UPDATE limit_notice n SET read_at=coalesce(read_at,clock_timestamp())
        FROM agent_connection c JOIN device d ON d.id=c.device_id
        WHERE n.connection_id=c.id AND n.owner_id=$1 AND n.id::text=$2
          AND d.revoked_at IS NULL AND c.revoked_at IS NULL`,[owner,id]);
      return !!result.affectedRows;
    }).catch(denyConflict(false));
  }
}

export type Inbox = Awaited<ReturnType<AgentNotices['page']>>;
