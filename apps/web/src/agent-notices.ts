import { lockSession, denyConflict } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';

export type Notice = { id:string; device:string; kind:'confirmed'|'estimated'; provider:string; model:string; at:number; unread:boolean };
type Source = {id:string; owner_id:string; model:string; adapter_id:string; version:string};
type Meter = {cycle:string; state:string; observation_seq:string; observed_at:Date};

function positive(value:string|null) {
  return value && /^[1-9][0-9]{0,15}$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : 0;
}

async function insertNotice(tx:Queryable,source:Source,cycle:number,kind:'confirmed'|'estimated') {
  await tx.query(`
    INSERT INTO limit_notice(owner_id,connection_id,model,cycle,kind)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING
  `,[source.owner_id,source.id,source.model,cycle,kind]);
}

// No real quota sources are enabled until their contracts have been verified.
export class AgentNotices {
  constructor(private db:Database,private verified:ReadonlySet<string>=new Set()) {}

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
      // Serialize even the first observation, in the same order as disconnect.
      const locked=await tx.query('SELECT id FROM device WHERE id=$1 AND revoked_at IS NULL FOR UPDATE',[device]);
      if (!locked.rows.length) return false;
      const {rows:[source]}=await tx.query<Source>(`
        SELECT c.id,c.owner_id,c.model,c.adapter_id,c.version FROM agent_connection c
        JOIN device d ON d.id=c.device_id JOIN workspace w ON w.id=d.workspace_id AND w.owner_id=c.owner_id
        WHERE c.id::text=$1 AND d.id=$2 AND c.enabled AND c.revoked_at IS NULL
          AND c.capabilities ? 'limit.read' AND c.auth_state='ok'
          AND c.last_seen_at>clock_timestamp()-interval '10 seconds' FOR UPDATE OF c
      `,[connection,device]);
      if (!source || !this.verified.has(source.adapter_id+'@'+source.version)) return false;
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
    return {items,unread,next:rows.length>20 ? items[19].id : null};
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
