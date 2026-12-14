import { storeSend, storeResponse } from './agent-chats.ts';
import { validJobLink } from './device-link.ts';
import { chargeRemote, linkIdleMinutes } from './remote-guard.ts';
import { lockSession, denyConflict } from './access-lock.ts';
import { authorizeConnection } from './agent-connections.ts';
import { usableFolder } from './agent-folders.ts';
import { randomBytes } from 'node:crypto';
import { hashToken } from './auth.ts';
import type { ServerResponse } from 'node:http';
import type { Database } from './database.ts';

const active = new Set(['pending', 'running', 'cancelling']);

export function validLocalModel(model: string) {
  return /^[\w./:-]{1,100}$/.test(model) && !model.toLowerCase().endsWith('-cloud');
}

type State = 'pending' | 'running' | 'cancelling' | 'completed' | 'cancelled' | 'denied' | 'failed' | 'revoked' | 'expired' | 'interrupted';
type AgentEvent = { sequence: number; state: State; kind: 'state' | 'text'; reason: string | null; text?: string };
type Session = { id: string; chat:string|null; sent?:string; device: string; connection: string | null; model: string; state: State; events: AgentEvent[] };
type Payload = { finished?:boolean; chat:string|null; consentScope?:string; closed?:boolean; sent?:string; link:string|null; prompt: string; until: number; text: Map<number, string> };

const transitions = {
  deny: ['pending', 'denied', 'local_denial'],
  cancelled: ['cancelling', 'cancelled', 'transport_aborted'],
  cancelled_before_dispatch: ['cancelling', 'cancelled', 'bridge_reported_not_started'],
  cancelled_before_provider: ['cancelling', 'cancelled', 'bridge_stopped_before_provider'],
  cancelled_unconfirmed: ['cancelling', 'cancelled', 'transport_abort_unconfirmed'],
  // Only for connections that announced (verified) cancel.confirm. Checked in the UPDATE below.
  cancelled_confirmed: ['cancelling', 'cancelled', 'provider_confirmed'],
  failed: ['running', 'failed', 'bridge_reported_failure'],
  completed: ['running', 'completed', 'provider_response_completed'],
  text: ['running', 'running', null]
} as const;

export async function interruptAgentJobs(db: Database) {
  await db.query(`
    WITH changed AS (
      UPDATE agent_job SET state = 'interrupted', sequence = sequence + 1,
        end_reason = 'backend_restarted', finished_at = now()
      WHERE state IN ('pending', 'running', 'cancelling')
      RETURNING id, sequence, state, end_reason
    )
    INSERT INTO agent_job_event (session_id, sequence, state, kind, reason)
    SELECT id, sequence, state, 'state', end_reason FROM changed
  `);
}

export class AgentSessions {
  private payloads = new Map<string, Payload>();
  private workers = new Map<string, { model: string; until: number }>();

  constructor(private db: Database) {}

  private pruneMemory() {
    const now = Date.now();
    for (const [device, worker] of this.workers) if (worker.until <= now) this.workers.delete(device);
    for (const [id, payload] of this.payloads) if (payload.until <= now) this.payloads.delete(id);
  }

  async sweep() {
    this.pruneMemory();
    const { rows } = await this.db.query<{ session_id: string }>(`
      WITH changed AS (
        UPDATE agent_job SET state = 'expired', sequence = sequence + 1, finished_at = now(),
          end_reason = CASE WHEN state = 'cancelling' THEN 'transport_abort_unconfirmed'
            WHEN dispatch_hash IS NOT NULL AND dispatch_expires_at <= now() THEN 'dispatch_grant_expired' ELSE 'deadline_elapsed' END
        WHERE state IN ('pending', 'running', 'cancelling') AND (expires_at <= now() OR
          (state = 'running' AND dispatch_hash IS NOT NULL AND dispatch_expires_at <= now()))
        RETURNING id, sequence, state, end_reason
      )
      INSERT INTO agent_job_event (session_id, sequence, state, kind, reason)
      SELECT id, sequence, state, 'state', end_reason FROM changed RETURNING session_id
    `);
    for (const row of rows) this.clearPrompt(row.session_id);
    await this.db.query("DELETE FROM agent_job WHERE finished_at < now() - interval '7 days'");
  }

  private clearPrompt(id: string) {
    const payload = this.payloads.get(id);
    if (payload) payload.prompt = '';
  }

  advertise(device: string, model: string) {
    this.pruneMemory();
    if (!this.workers.has(device) && this.workers.size >= 64) return false;
    this.workers.set(device, { model, until: Date.now() + 10_000 });
    return true;
  }

  model(device: string) {
    this.pruneMemory();
    return this.workers.get(device)?.model;
  }

  async create(owner: string, workspace: string, device: string, model: string, prompt: string, connection: string | null = null, sessionHash?:string, link:string|null=null, expectedChat:string|null=null, folder:string|null=null) {
    if (folder && !connection) return;
    if ((!connection && this.model(device) !== model) || this.payloads.size >= 128) return;
    let reserved: string | undefined;
    try {
      return await this.db.transaction(async tx => {
        if ((!connection && this.model(device) !== model) || this.payloads.size >= 128) return;
        if (sessionHash) {
          const {rows:[user]} = await tx.query<{mobile:boolean}>(`
            SELECT mobile FROM session WHERE account_id=$1 AND token_hash=$2 AND active_workspace=$3
              AND expires_at>clock_timestamp() FOR SHARE`,[owner,sessionHash,workspace]);
          if (!user || user.mobile !== Boolean(link)) return;
        }
        if (link && (!connection || !sessionHash)) return;
        if (connection && (!sessionHash || !await lockSession(tx,owner,sessionHash,workspace))) return;
        // Session, then the rate advisory lock, then device and link locks.
        if (link) await chargeRemote(tx,'start',{owner,workspace,hash:sessionHash!});
        if (!await authorizeConnection(tx, device, connection, model)) return;
        if (connection && !await lockSession(tx,owner,sessionHash!,workspace)) return;
        // The device is locked by authorizeConnection, so a folder revocation cannot interleave.
        if (folder && !await usableFolder(tx,folder,device,owner,connection!)) return;
        if (link) {
          const used = await tx.query(`UPDATE device_link l SET last_used_at=clock_timestamp()
            FROM session s WHERE l.id=$1 AND l.desktop_device_id=$2 AND s.token_hash=$3
            AND s.family_id=l.mobile_session_family AND l.revoked_at IS NULL
            AND COALESCE(l.last_used_at,l.approved_at) > clock_timestamp() - make_interval(mins => $4::int)
            AND EXISTS (SELECT FROM active_device_link WHERE id=l.id)`,[link,device,sessionHash,linkIdleMinutes()]);
          if (!used.affectedRows) return;
        }
        const { rows: [job] } = await tx.query<{ session_id: string; chat_id:string|null }>(`
          WITH permitted AS MATERIALIZED (
            SELECT device.id FROM device JOIN workspace ON workspace.id = device.workspace_id
            WHERE device.id = $3 AND workspace.id = $2 AND workspace.owner_id = $1 AND device.revoked_at IS NULL
            FOR UPDATE OF device
          ), new_job AS (
            INSERT INTO agent_job (owner_id, workspace_id, device_id, model, connection_id, device_link_id, adapter, chat_id, folder_id)
            SELECT $1, $2, p.id, $4, $5, $6, COALESCE(c.adapter_id, 'ollama'), chat.id, $8::uuid
            FROM permitted p
            LEFT JOIN agent_connection c ON c.id=$5 AND c.device_id=p.id AND c.owner_id=$1
            LEFT JOIN agent_chat chat ON chat.connection_id=c.id AND chat.owner_id=c.owner_id
            WHERE ($5::uuid IS NULL OR chat.id IS NOT NULL) AND ($7::text IS NULL OR chat.id::text=$7)
            ON CONFLICT DO NOTHING
            RETURNING id, sequence, state, chat_id
          ), recorded AS (
            INSERT INTO agent_job_event (session_id, sequence, state, kind)
            SELECT id, sequence, state, 'state' FROM new_job RETURNING session_id
          )
          SELECT session_id,chat_id FROM recorded JOIN new_job ON id=session_id
        `, [owner, workspace, device, model, connection, link, expectedChat, folder]);
        if (!job) return;
        reserved = job.session_id;
        const consentScope = connection && sessionHash ? await storeSend(tx,reserved,prompt,sessionHash) : undefined;
        this.payloads.set(reserved, { chat:job.chat_id, consentScope, link, prompt, sent: connection ? prompt : undefined, until: Date.now() + 390_000, text: new Map() });
        return reserved;
      }).catch(denyConflict(undefined));
    } catch (error) {
      if (reserved) this.payloads.delete(reserved);
      throw error;
    }
  }

  async next(device: string, model: string, connection: string | null = null) {
    const { rows: [job] } = await this.db.query<{ id: string; adapter: string; expires_at: Date; folder_id: string | null;
      chat_id: string | null; resumable: boolean }>(`
      SELECT j.id, j.adapter, j.expires_at, j.folder_id, j.chat_id,
        (j.chat_id IS NOT NULL AND EXISTS (SELECT 1 FROM agent_connection rc WHERE rc.id=j.connection_id
          AND rc.capabilities ? 'session.resume')) AS resumable FROM agent_job j JOIN device d ON d.id = j.device_id
      WHERE j.device_id = $1 AND j.connection_id IS NOT DISTINCT FROM $3::uuid
        AND ($3 IS NULL OR EXISTS (SELECT 1 FROM agent_connection c JOIN workspace w ON w.id=d.workspace_id
          WHERE c.id=$3 AND w.owner_id=c.owner_id AND c.enabled AND c.revoked_at IS NULL
            AND c.last_seen_at > clock_timestamp() - interval '10 seconds'
            AND c.capabilities ? 'chat.text'
            AND (c.adapter_id = 'ollama' OR (c.auth_state = 'ok' AND c.capabilities ? 'auth.status'))))
        AND (j.device_link_id IS NULL OR EXISTS (SELECT FROM active_device_link WHERE id=j.device_link_id))
        AND j.model = $2 AND j.state = 'pending'
        AND j.expires_at > now() AND d.revoked_at IS NULL
    `, [device, model, connection]);
    const prompt = job && this.payloads.get(job.id)?.prompt;
    if (job && prompt) return {
      id: job.id, device, model, prompt, expiresAt: job.expires_at.getTime(),
      operation: 'agent.text.generate', folder: job.folder_id ?? '',
      ...(connection ? {version:3, connection, adapter:job.adapter, ...(job.resumable ? {resume:'1', chat:job.chat_id} : {})} : {version:2})
    };
  }

  async forOwner(id: string, owner: string, workspace: string, hash:string, chat:string|null=null): Promise<Session | undefined> {
    // Text and stage metadata are read together. A revoked or interrupted session never replays output.
    const { rows } = await this.db.query<AgentEvent & { chat_id:string|null; job_state: State; device_id: string; connection_id: string | null; adapter:string; model: string }>(`
      SELECT j.chat_id, j.device_id, j.connection_id, j.adapter, j.model, j.state AS job_state, e.sequence, e.state, e.kind, e.reason
      FROM agent_job j JOIN agent_job_event e ON e.session_id = j.id
      JOIN session s ON s.account_id=j.owner_id AND s.active_workspace=j.workspace_id
      LEFT JOIN active_device_link l ON l.id=j.device_link_id
      WHERE j.id::text=$1 AND j.owner_id=$2 AND j.workspace_id=$3
        AND s.token_hash=$4 AND s.expires_at>clock_timestamp()
        AND ($5::text IS NULL OR j.chat_id::text=$5)
        AND (j.device_link_id IS NULL OR l.id IS NOT NULL)
        AND (NOT s.mobile OR l.mobile_session_family=s.family_id)
        AND (j.connection_id IS NULL OR EXISTS (
          SELECT FROM agent_connection c JOIN device d ON d.id=c.device_id
          JOIN workspace w ON w.id=d.workspace_id
          WHERE c.id=j.connection_id AND c.enabled AND c.revoked_at IS NULL
            AND d.revoked_at IS NULL AND w.id=j.workspace_id AND w.owner_id=j.owner_id))
      ORDER BY e.sequence
    `, [id, owner, workspace, hash, chat]);
    if (!rows.length) return;
    const state = rows[0].job_state;
    this.pruneMemory();
    const text = state === 'revoked' || state === 'interrupted' || this.payloads.get(id)?.closed ? undefined : this.payloads.get(id)?.text;
    return { id, chat:rows[0].chat_id, sent:text ? this.payloads.get(id)?.sent : undefined, device: rows[0].device_id, connection: rows[0].connection_id, model: rows[0].model, state, events: rows.map(({ sequence, state, kind, reason }) => ({
      sequence, state, kind, reason, ...(kind === 'text' && text?.has(sequence) ? { text: text.get(sequence) } : {})
    })) };
  }

  async history(owner: string, workspace: string) {
    const { rows } = await this.db.query<{ id: string; device_id: string; connection_id: string | null; adapter:string; model: string; state: State; created_at: Date; end_reason: string | null }>(`
      SELECT id, device_id, connection_id, adapter, model, state, created_at, end_reason FROM agent_job
      WHERE owner_id = $1 AND workspace_id = $2
      ORDER BY created_at DESC, id DESC LIMIT 20
    `, [owner, workspace]);
    return rows;
  }

  async state(id: string, device: string, connection: string | null = null) {
    const { rows: [job] } = await this.db.query<{ state: State }>(
      `SELECT state FROM agent_job WHERE id = $1 AND device_id = $2 AND (device_link_id IS NULL OR EXISTS (SELECT FROM active_device_link WHERE id=agent_job.device_link_id)) AND connection_id IS NOT DISTINCT FROM $3::uuid
        AND ($3 IS NULL OR state NOT IN ('pending','running','cancelling') OR
          (expires_at > clock_timestamp() AND EXISTS (SELECT 1 FROM agent_connection c
            JOIN device d ON d.id=c.device_id JOIN workspace w ON w.id=d.workspace_id
            WHERE c.id=$3 AND w.owner_id=c.owner_id AND d.revoked_at IS NULL AND c.enabled AND c.revoked_at IS NULL
            AND c.last_seen_at > clock_timestamp() - interval '10 seconds'
            AND c.capabilities ? 'chat.text'
            AND (c.adapter_id = 'ollama' OR (c.auth_state = 'ok' AND c.capabilities ? 'auth.status')))))`, [id, device, connection]
    );
    return job?.state;
  }

  async issueDispatchGrant(id: string, device: string, operation: string, model: string, connection: string | null = null) {
    return this.db.transaction(async tx => {
      if (!await authorizeConnection(tx, device, connection, model)) return;
      if (!await validJobLink(tx,id)) return;
      const token = randomBytes(32).toString('base64url');
      const { rows: [grant] } = await tx.query<{ dispatch_expires_at: Date }>(`
        WITH permitted AS MATERIALIZED (
          SELECT id FROM device WHERE id = $2 AND revoked_at IS NULL FOR UPDATE
        ), issued AS (
          UPDATE agent_job j SET state = 'running', sequence = sequence + 1,
            dispatch_hash = $5, dispatch_expires_at = LEAST(expires_at, clock_timestamp() + interval '5 seconds')
          FROM permitted d WHERE j.id = $1 AND j.device_id = d.id AND j.connection_id IS NOT DISTINCT FROM $6::uuid AND j.operation = $3 AND j.model = $4
            AND j.state = 'pending' AND j.expires_at > clock_timestamp()
          RETURNING j.id, j.sequence, j.dispatch_expires_at
        ), audit AS (
          INSERT INTO agent_job_event(session_id, sequence, state, kind)
          SELECT id, sequence, 'running', 'state' FROM issued RETURNING session_id
        )
        SELECT dispatch_expires_at FROM issued JOIN audit ON issued.id = audit.session_id
      `, [id, device, operation, model, hashToken(token), connection]);
      if (!grant) return;
      this.clearPrompt(id);
      return { token, expiresAt: grant.dispatch_expires_at.getTime() };
    });
  }

  async consumeDispatchGrant(id: string, device: string, operation: string, model: string, token: string, connection: string | null = null) {
    return this.db.transaction(async tx => {
      if (!await authorizeConnection(tx, device, connection, model)) return false;
      if (!await validJobLink(tx,id)) return false;
      const result = await tx.query(`
        WITH permitted AS MATERIALIZED (
          SELECT id FROM device WHERE id = $2 AND revoked_at IS NULL FOR UPDATE
        )
        UPDATE agent_job j SET dispatch_hash = NULL, dispatched_at = clock_timestamp()
        FROM permitted d WHERE j.id = $1 AND j.device_id = d.id AND j.connection_id IS NOT DISTINCT FROM $6::uuid AND j.operation = $3 AND j.model = $4
          AND j.state = 'running' AND j.dispatch_hash = $5 AND j.dispatched_at IS NULL
          AND j.dispatch_expires_at > clock_timestamp() AND j.expires_at > clock_timestamp()
      `, [id, device, operation, model, hashToken(token), connection]);
      return result.affectedRows === 1;
    });
  }

  async apply(id: string, device: string, action: string, sequence: number, text: string, connection: string | null = null) {
    if (connection && (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > 512)) return false;
    if (!Object.hasOwn(transitions, action)) return false;
    const [from, to, reason] = transitions[action as keyof typeof transitions];
    const isText = action === 'text';
    const requiresDispatch = isText || action === 'completed' ||
      (from === 'cancelling' && action !== 'cancelled_before_dispatch');
    const bytes = isText ? Buffer.byteLength(text) : 0;
    if (isText && (!Number.isSafeInteger(sequence) || !bytes || bytes > 4096)) return false;
    let cachedSequence: number | undefined;
    try {
      const changed = await this.db.transaction(async tx => {
        const payload = this.payloads.get(id);
        const scope = action === 'completed' && payload?.consentScope;
        const authorized = scope && (await tx.query(
          'SELECT 1 FROM session WHERE scope_version=$1 AND expires_at>clock_timestamp() FOR SHARE',[scope])).rows.length;
        if (!await authorizeConnection(tx, device, connection) || !await validJobLink(tx,id)) return false;
        const { rows: [job] } = await tx.query<{ sequence: number }>(`
          WITH permitted AS MATERIALIZED (
            SELECT id FROM device WHERE id = $2 AND revoked_at IS NULL FOR UPDATE
          ), changed AS (
            UPDATE agent_job j SET state = $4, provider_seq = j.provider_seq + CASE WHEN $10::uuid IS NULL THEN 0 ELSE 1 END, sequence = j.sequence + 1, output_bytes = j.output_bytes + $5,
              end_reason = $8, finished_at = CASE WHEN $8::text IS NULL THEN NULL ELSE now() END
            FROM permitted d WHERE j.id = $1 AND j.device_id = d.id AND j.connection_id IS NOT DISTINCT FROM $10::uuid
              AND ($10 IS NULL OR j.provider_seq + 1 = $7)
              AND j.state = $3 AND j.expires_at > clock_timestamp()
              AND (NOT ($6 OR $4='completed') OR NOT EXISTS (
                SELECT FROM approval_request WHERE attempt_id=j.id AND delivered_at IS NULL))
              AND ($8::text IS DISTINCT FROM 'bridge_reported_not_started' OR j.dispatched_at IS NULL)
              AND ($8::text IS DISTINCT FROM 'bridge_stopped_before_provider' OR j.output_bytes = 0)
              AND ($9::boolean = false OR j.dispatched_at IS NOT NULL)
              AND ($8::text IS DISTINCT FROM 'provider_confirmed' OR EXISTS (
                SELECT FROM agent_connection c WHERE c.id=j.connection_id AND c.capabilities ? 'cancel.confirm'))
              AND (NOT $6::boolean OR (($10 IS NOT NULL OR j.sequence + 1 = $7) AND j.sequence < 512 AND j.output_bytes + $5 <= 65536))
            RETURNING j.id, j.sequence, j.state
          )
          INSERT INTO agent_job_event (session_id, sequence, state, kind, reason)
          SELECT id, sequence, state, CASE WHEN $6 THEN 'text' ELSE 'state' END, $8 FROM changed
          RETURNING sequence
        `, [id, device, from, to, bytes, isText, isText || connection ? sequence : 0, reason, requiresDispatch, connection]);
        if (!job) return false;
        if (isText) {
          cachedSequence = job.sequence;
          if (payload && (!payload.closed || payload.consentScope)) payload.text.set(job.sequence, text);
        } else if (scope && authorized && payload) {
          await storeResponse(tx,id,scope,[...payload.text.values()].join(''));
        }
        return true;
      });
      if (changed && !isText) {
        this.clearPrompt(id);
        const payload = this.payloads.get(id);
        if (payload) {
          payload.finished = true;
          if (payload.closed) payload.text.clear();
        }
      }
      return changed;
    } catch (error) {
      if (cachedSequence !== undefined) this.payloads.get(id)?.text.delete(cachedSequence);
      throw error;
    }
  }

  async cancel(id: string, owner: string, workspace: string, hash:string, chat:string|null=null) {
    const result = await this.db.transaction(async tx => {
      if (!await lockSession(tx,owner,hash,workspace)) return;
      await chargeRemote(tx,'decision',{owner,workspace,hash});
      return tx.query(`
      WITH changed AS (
        UPDATE agent_job SET state = CASE WHEN state = 'pending' THEN 'cancelled' ELSE 'cancelling' END,
          sequence = sequence + 1,
          end_reason = CASE WHEN state = 'pending' THEN 'cancelled_before_start' ELSE NULL END,
          finished_at = CASE WHEN state = 'pending' THEN now() ELSE NULL END
        WHERE id::text = $1 AND owner_id = $2 AND workspace_id = $3
          AND state IN ('pending', 'running') AND expires_at > now()
          AND ($5::text IS NULL OR chat_id::text=$5)
          AND EXISTS (SELECT FROM session s LEFT JOIN active_device_link l ON l.id=agent_job.device_link_id
            WHERE s.token_hash=$4 AND s.account_id=$2 AND s.active_workspace=$3 AND s.expires_at>clock_timestamp()
              AND (agent_job.device_link_id IS NULL OR l.id IS NOT NULL)
              AND (NOT s.mobile OR (l.mobile_session_family=s.family_id
                AND COALESCE(l.last_used_at,l.approved_at) > clock_timestamp() - make_interval(mins => $6::int))))
        RETURNING id, sequence, state, end_reason, device_link_id
      ), used AS (
        UPDATE device_link SET last_used_at=clock_timestamp() WHERE id IN (SELECT device_link_id FROM changed)
          AND EXISTS (SELECT FROM session WHERE token_hash=$4 AND mobile)
      )
      INSERT INTO agent_job_event (session_id, sequence, state, kind, reason)
      SELECT id, sequence, state, 'state', COALESCE(end_reason, 'cancel_requested') FROM changed
      `, [id, owner, workspace, hash, chat, linkIdleMinutes()]);
    }).catch(denyConflict(undefined));
    if (result?.affectedRows) this.clearPrompt(id);
    return Boolean(result?.affectedRows);
  }

  eraseChat(chat:string) {
    for (const [id,payload] of this.payloads) {
      if (payload.chat !== chat || !payload.consentScope) continue;
      payload.consentScope = undefined;
      this.closeChat(id);
    }
  }

  closeChat(id:string) {
    const payload = this.payloads.get(id);
    if (!payload) return;
    payload.closed = true;
    payload.sent = undefined;
    if (!payload.consentScope || payload.finished) payload.text.clear();
  }

  forgetLink(link:string) {
    for (const [id,payload] of this.payloads) if (payload.link && (!link || payload.link===link)) this.payloads.delete(id);
  }

  forgetSessions(ids: string[]) {
    for (const id of ids) this.payloads.delete(id);
  }

  forgetDevice(device: string, sessions: string[]) {
    this.workers.delete(device);
    for (const id of sessions) this.payloads.delete(id);
  }
}

// New clients scope every cursor to one attempt. Existing numeric streams stay compatible.
export function agentCursor(job: Session, params: URLSearchParams, header?: string) {
  const scoped = params.get('resume') === '1';
  const after = params.get('after');
  if (['after','resume','session','chat'].some(k => params.getAll(k).length > 1)) return;
  if (scoped && job.chat !== params.get('chat')) return;
  if (!scoped && (after !== null || params.has('resume'))) return;
  if (header !== undefined && after !== null && header !== after) return;
  const raw = header ?? after;
  const prefix = scoped ? job.id + ':' : '';
  if (raw === undefined || raw === null) return {cursor:0, prefix};
  if (!raw.startsWith(prefix)) return;
  const value = raw.slice(prefix.length);
  if (!/^(0|[1-9][0-9]{0,3})$/.test(value)) return;
  const cursor = Number(value);
  if (cursor > (job.events.at(-1)?.sequence ?? 0)) return;
  return {cursor, prefix};
}

export function streamAgentSession(
  res: ServerResponse, initial: Session, {cursor, prefix}: {cursor:number; prefix:string}, authorize: () => Promise<Session | undefined>
) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
  res.write('retry: 1000\n\n');
  let timer: NodeJS.Timeout;
  function send(job: Session | undefined) {
    if (res.destroyed || res.writableEnded) return;
    if (!job) return res.end('event: revoked\ndata: {}\n\n');
    for (const event of job.events) {
      if (event.sequence <= cursor) continue;
      if (prefix && (event.sequence !== cursor+1 || (event.kind==='text' && !event.text))) {
        return res.end('event: unavailable\ndata: {}\n\n');
      }
      cursor = event.sequence;
      if (!res.write(`id: ${prefix}${cursor}\nevent: output\ndata: ${JSON.stringify(event)}\n\n`)) return res.end();
    }
    if (!active.has(job.state)) return res.end('event: closed\ndata: {}\n\n');
    timer = setTimeout(() => { void authorize().then(send).catch(() => res.end()); }, 250);
  }
  res.once('close', () => clearTimeout(timer));
  send(initial);
}
