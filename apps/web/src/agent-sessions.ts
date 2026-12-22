import { randomBytes } from 'node:crypto';
import { hashToken } from './auth.ts';
import type { ServerResponse } from 'node:http';
import type { Database } from './database.ts';
import { enforceStartLimit } from './limits.ts';
import { attachChat, storeResponse } from './agent-chats.ts';
import { lockSession } from './access-lock.ts';
import { liveHub, type AgentConn } from './live-hub.ts';

const active = new Set(['pending', 'running', 'cancelling']);

export function validLocalModel(model: string) {
  return /^[\w./:-]{1,100}$/.test(model) && !model.toLowerCase().endsWith('-cloud');
}

type State = 'pending' | 'running' | 'cancelling' | 'completed' | 'cancelled' | 'denied' | 'failed' | 'revoked' | 'expired' | 'interrupted';
type AgentEvent = { sequence: number; state: State; kind: 'state' | 'text'; reason: string | null; text?: string };
type Session = { id: string; device: string; model: string; chat: string | null; expiresAt: number; state: State; events: AgentEvent[] };
// `sent` é a cópia mostrada ao dono no chat; `done`, `viewers` e `leftAt` controlam o descarte do texto volátil.
type Payload = { owner: string; prompt: string; sent: string; until: number; text: Map<number, string>; done: boolean; viewers: number; leftAt?: number };

export const maxActiveJobsPerOwner = 4;
// Adaptadores com execução revisada. Lista fechada: cada um novo entra junto com o seu cliente no Bridge e a sua regra em
// talkbyte_device_allows (1065 e 1066).
export const executableAdapters: readonly string[] = ['ollama', 'claude-code', 'codex'];
// Depois que a tentativa termina e ninguém mais a acompanha, o texto em memória some neste prazo (cobre uma reconexão rápida).
export const volatileGraceMs = 30_000;

const transitions = {
  deny: ['pending', 'denied', 'local_denial'],
  cancelled: ['cancelling', 'cancelled', 'transport_aborted'],
  cancelled_before_dispatch: ['cancelling', 'cancelled', 'bridge_reported_not_started'],
  cancelled_before_provider: ['cancelling', 'cancelled', 'bridge_stopped_before_provider'],
  cancelled_unconfirmed: ['cancelling', 'cancelled', 'transport_abort_unconfirmed'],
  failed: ['running', 'failed', 'bridge_reported_failure'],
  completed: ['running', 'completed', 'provider_response_completed'],
  text: ['running', 'running', null]
} as const;

export const leaseMs = 30_000;
export const renewMs = 10_000;
export const newInstance = () => randomBytes(12).toString('base64url');

// Ao abrir. PGlite é de processo único: tudo que ficou ativo é de uma execução anterior e é interrompido.
// PostgreSQL compartilhado: só jobs sem dono, com lease vencido ou desta mesma instância; o lease válido de outra instância é preservado.
export async function interruptAgentJobs(db: Database, instance: string | undefined) {
  await db.query(`
    WITH changed AS (
      UPDATE agent_job SET state = 'interrupted', sequence = sequence + 1, epoch = epoch + 1,
        end_reason = 'backend_restarted', finished_at = now()
      WHERE state IN ('pending', 'running', 'cancelling')
        AND ($1::text IS NULL OR owner_instance IS NULL OR owner_instance = $1 OR lease_until IS NULL OR lease_until <= clock_timestamp())
      RETURNING id, sequence, state, end_reason
    )
    INSERT INTO agent_job_event (session_id, sequence, state, kind, reason)
    SELECT id, sequence, state, 'state', end_reason FROM changed
  `, [instance ?? null]);
}

export class AgentSessions {
  private payloads = new Map<string, Payload>();
  // Anúncios por computador e, dentro dele, por adaptador: um Bridge nunca sobrescreve nem derruba o do outro adaptador.
  private workers = new Map<string, { owner?: string; connections: Map<string, { model: string; until: number }> }>();

  private lastRenew = Date.now();

  private db: Database;
  private graceMs: number;
  private adapters: readonly string[];
  // `adapters` só muda nos ensaios com um segundo adaptador simulado.
  constructor(db: Database, graceMs = volatileGraceMs, adapters = executableAdapters) {
    this.db = db;
    this.graceMs = graceMs;
    this.adapters = adapters;
  }

  accepts(adapter: string) {
    return this.adapters.includes(adapter);
  }

  // Instância só existe em PostgreSQL compartilhado; sem ela (PGlite) não há lease nem fencing.
  private get instance() { return this.db.instance ?? null; }

  // Renova o lease dos jobs desta instância. Não ressuscita lease já perdido. Sob pressão do pool pula,
  // desde que ainda sobre mais da metade do lease. Falha de renovação nunca repete escrita de resultado.
  async renewLeases() {
    if (!this.db.instance) return;
    const pressure = this.db.pressure?.();
    const busy = pressure && (pressure.waiting > 0 || pressure.busy >= pressure.capacity - 1);
    if (busy && Date.now() - this.lastRenew < leaseMs / 2) return;
    await this.db.query(`
      UPDATE agent_job SET lease_until = clock_timestamp() + make_interval(secs => $2::int)
      WHERE owner_instance = $1 AND state IN ('pending', 'running', 'cancelling') AND lease_until > clock_timestamp()
    `, [this.db.instance, leaseMs / 1000]);
    this.lastRenew = Date.now();
  }

  private pruneMemory() {
    const now = Date.now();
    for (const [device, worker] of this.workers) {
      for (const [adapter, connection] of worker.connections) if (connection.until <= now) worker.connections.delete(adapter);
      if (!worker.connections.size) this.workers.delete(device);
    }
    for (const [id, payload] of this.payloads) {
      if (payload.until <= now) this.payloads.delete(id);
      else if (payload.done && !payload.viewers && payload.leftAt !== undefined && payload.leftAt + this.graceMs <= now) this.discard(payload);
    }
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
    for (const row of rows) this.finish(row.session_id);
    if (this.db.instance) {
      // Dono morto: lease vencido (ou job sem dono). Qualquer instância recupera.
      const { rows: lost } = await this.db.query<{ session_id: string }>(`
        WITH changed AS (
          UPDATE agent_job SET state = 'interrupted', sequence = sequence + 1, epoch = epoch + 1,
            end_reason = 'lease_expired', finished_at = now()
          WHERE state IN ('pending', 'running', 'cancelling') AND (lease_until IS NULL OR lease_until <= clock_timestamp())
          RETURNING id, sequence, state, end_reason
        )
        INSERT INTO agent_job_event (session_id, sequence, state, kind, reason)
        SELECT id, sequence, state, 'state', end_reason FROM changed RETURNING session_id
      `);
      for (const row of lost) this.finish(row.session_id);
    }
    await this.db.query("DELETE FROM agent_job WHERE finished_at < now() - interval '7 days'");
  }

  private clearPrompt(id: string) {
    const payload = this.payloads.get(id);
    if (payload) payload.prompt = '';
  }

  private finish(id: string) {
    const payload = this.payloads.get(id);
    if (payload) { payload.prompt = ''; payload.done = true; }
  }

  private discard(payload: Payload) {
    payload.prompt = '';
    payload.sent = '';
    payload.text.clear();
  }

  // Um acompanhante (SSE) entrou. Devolve a função que registra a saída dele.
  watch(id: string) {
    const payload = this.payloads.get(id);
    if (!payload) return () => {};
    payload.viewers++;
    return () => { if (!--payload.viewers) payload.leftAt = Date.now(); };
  }

  // Logout: o texto volátil das tentativas já terminadas da conta não espera o prazo.
  forgetOwner(owner: string) {
    for (const payload of this.payloads.values()) if (payload.owner === owner && payload.done) this.discard(payload);
  }

  // Texto digitado nesta execução, só para o próprio dono ver no chat.
  sentOf(id: string) {
    this.pruneMemory();
    return this.payloads.get(id)?.sent || undefined;
  }

  // Teto global de 64 computadores anunciando e, dentro dele, 16 por dono (N3): uma conta não esgota a vaga das outras.
  // Cada computador tem no máximo um anúncio por adaptador aceito.
  advertise(device: string, model: string, owner?: string, adapter = 'ollama') {
    this.pruneMemory();
    if (!this.accepts(adapter)) return false;
    let worker = this.workers.get(device);
    if (!worker) {
      if (this.workers.size >= 64) return false;
      if (owner && [...this.workers.values()].filter(item => item.owner === owner).length >= 16) return false;
      worker = { owner, connections: new Map() };
      this.workers.set(device, worker);
    }
    worker.connections.set(adapter, { model, until: Date.now() + 10_000 });
    return true;
  }

  // O que está anunciado agora no computador (nunca vem do formulário), em ordem de adaptador.
  announced(device: string) {
    this.pruneMemory();
    return [...this.workers.get(device)?.connections ?? []].map(([adapter, { model }]) => ({ adapter, model }))
      .sort((a, b) => a.adapter.localeCompare(b.adapter));
  }

  // Adaptador que atende o pedido. Sem indicação, só vale se um único adaptador anuncia o modelo: nunca escolhe no lugar do dono.
  private connection(device: string, model: string, adapter?: string) {
    const found = this.announced(device).filter(item => item.model === model && (adapter === undefined || item.adapter === adapter));
    return found.length === 1 ? found[0].adapter : undefined;
  }

  // `phone`: aparelho ligado que pediu; o vínculo é reconferido e travado aqui, e revogar o aparelho encerra a tarefa.
  async create(owner: string, workspace: string, device: string, model: string, prompt: string, tokenHash?: string, phone?: string, adapter?: string) {
    const provider = this.connection(device, model, adapter);
    if (!provider || this.payloads.size >= 128) return;
    let reserved: string | undefined;
    try {
      return await this.db.transaction(async tx => {
        if (this.connection(device, model, provider) !== provider || this.payloads.size >= 128) return;
        // Sessão antes de tudo: com o histórico ligado, o envio é gravado nesta transação.
        if (tokenHash !== undefined && !await lockSession(tx, owner, tokenHash, workspace)) return;
        if (phone !== undefined && !(await tx.query(
          'SELECT id FROM device_link WHERE phone_id = $1 AND device_id = $2 AND approved_at IS NOT NULL FOR SHARE', [phone, device])).rows.length) return;
        // Teto por conta e hora (N5), contado sob a trava advisory da conta antes da trava do dispositivo.
        await enforceStartLimit(tx, 'agent.start', owner,
          "SELECT count(*)::int AS total FROM agent_job WHERE owner_id=$1 AND created_at > clock_timestamp() - interval '1 hour'",
          'sessões do agente');
        // Várias IAs respondem ao mesmo tempo (uma por computador e adaptador), até o teto da conta; a trava de taxa serializa a contagem.
        const { rows: [running] } = await tx.query<{ total: number }>(
          "SELECT count(*)::int AS total FROM agent_job WHERE owner_id = $1 AND state IN ('pending', 'running', 'cancelling') AND expires_at > clock_timestamp()", [owner]);
        if (running.total >= maxActiveJobsPerOwner) return;
        // Permissões do dispositivo e política de IA do workspace (integrations.ts): a regra única do banco, de novo na hora de gravar.
        const { rows: [rule] } = await tx.query<{ ok: boolean }>("SELECT talkbyte_device_allows($1::uuid, 'generate', $2, $3) AS ok", [device, model, provider]);
        if (!rule?.ok) return;
        const { rows: [job] } = await tx.query<{ session_id: string }>(`
          WITH permitted AS MATERIALIZED (
            SELECT device.id FROM device JOIN workspace ON workspace.id = device.workspace_id
            WHERE device.id = $3 AND workspace.id = $2 AND workspace.owner_id = $1 AND device.revoked_at IS NULL
            FOR UPDATE OF device
          ), new_job AS (
            INSERT INTO agent_job (owner_id, workspace_id, device_id, model, adapter, owner_instance, lease_until)
            SELECT $1, $2, id, $4, $7::text, $5::text, CASE WHEN $5::text IS NULL THEN NULL ELSE clock_timestamp() + make_interval(secs => $6::int) END FROM permitted ON CONFLICT DO NOTHING
            RETURNING id, sequence, state
          )
          INSERT INTO agent_job_event (session_id, sequence, state, kind)
          SELECT id, sequence, state, 'state' FROM new_job RETURNING session_id
        `, [owner, workspace, device, model, this.instance, leaseMs / 1000, provider]);
        if (!job) return;
        reserved = job.session_id;
        await attachChat(tx, reserved, prompt);
        if (phone !== undefined) await tx.query('UPDATE agent_job SET phone_id = $2 WHERE id = $1', [reserved, phone]);
        this.payloads.set(reserved, { owner, prompt, sent: prompt, until: Date.now() + 390_000, text: new Map(), done: false, viewers: 0 });
        return reserved;
      });
    } catch (error) {
      if (reserved) this.payloads.delete(reserved);
      throw error;
    }
  }

  async next(device: string, model: string, adapter = 'ollama') {
    const { rows: [job] } = await this.db.query<{ id: string; expires_at: Date }>(`
      SELECT j.id, j.expires_at FROM agent_job j JOIN device d ON d.id = j.device_id
      WHERE j.device_id = $1 AND j.model = $2 AND j.adapter = $3 AND j.state = 'pending'
        AND j.expires_at > now() AND d.revoked_at IS NULL AND talkbyte_device_allows(j.device_id, 'generate', j.model, j.adapter)
    `, [device, model, adapter]);
    const prompt = job && this.payloads.get(job.id)?.prompt;
    if (job && prompt) return {
      id: job.id, device, model, prompt, expiresAt: job.expires_at.getTime(),
      operation: 'agent.text.generate', version: 2, ...(adapter === 'ollama' ? {} : { adapter })
    };
  }

  async forOwner(id: string, owner: string, workspace: string): Promise<Session | undefined> {
    // Text and stage metadata are read together. A revoked or interrupted session never replays output.
    this.pruneMemory();
    const { rows } = await this.db.query<AgentEvent & { job_state: State; device_id: string; model: string; chat_id: string | null; expires_at: Date }>(`
      SELECT j.device_id, j.model, j.chat_id, j.expires_at, j.state AS job_state, e.sequence, e.state, e.kind, e.reason
      FROM agent_job j JOIN agent_job_event e ON e.session_id = j.id
      WHERE j.id::text = $1 AND j.owner_id = $2 AND j.workspace_id = $3 ORDER BY e.sequence
    `, [id, owner, workspace]);
    if (!rows.length) return;
    const state = rows[0].job_state;
    const text = state === 'revoked' || state === 'interrupted' ? undefined : this.payloads.get(id)?.text;
    return { id, device: rows[0].device_id, model: rows[0].model, chat: rows[0].chat_id, expiresAt: new Date(rows[0].expires_at).getTime(), state, events: rows.map(({ sequence, state, kind, reason }) => ({
      sequence, state, kind, reason, ...(kind === 'text' && text?.has(sequence) ? { text: text.get(sequence) } : {})
    })) };
  }

  // Texto em memória de um evento (nunca de sessão revogada ou interrompida).
  textOf(id: string, state: string, sequence: number) {
    return state === 'revoked' || state === 'interrupted' ? undefined : this.payloads.get(id)?.text.get(sequence);
  }

  async history(owner: string, workspace: string) {
    const { rows } = await this.db.query<{ id: string; device_id: string; model: string; chat_id: string | null; state: State; created_at: Date }>(`
      SELECT id, device_id, model, chat_id, state, created_at FROM agent_job
      WHERE owner_id = $1 AND workspace_id = $2
      ORDER BY created_at DESC, id DESC LIMIT 20
    `, [owner, workspace]);
    return rows;
  }

  async state(id: string, device: string) {
    const { rows: [job] } = await this.db.query<{ state: State }>(
      'SELECT state FROM agent_job WHERE id = $1 AND device_id = $2', [id, device]
    );
    return job?.state;
  }

  async issueDispatchGrant(id: string, device: string, operation: string, model: string, adapter = 'ollama') {
    const token = randomBytes(32).toString('base64url');
    const { rows: [grant] } = await this.db.query<{ dispatch_expires_at: Date }>(`
      WITH permitted AS MATERIALIZED (
        SELECT id FROM device WHERE id = $2 AND revoked_at IS NULL FOR UPDATE
      ), issued AS (
        UPDATE agent_job j SET state = 'running', sequence = sequence + 1,
          dispatch_hash = $5, dispatch_expires_at = LEAST(expires_at, clock_timestamp() + interval '5 seconds')
        FROM permitted d WHERE j.id = $1 AND j.device_id = d.id AND j.operation = $3 AND j.model = $4 AND j.adapter = $7
          AND j.state = 'pending' AND j.expires_at > clock_timestamp() AND talkbyte_device_allows(j.device_id, 'generate', j.model, j.adapter)
          AND ($6::text IS NULL OR (j.owner_instance = $6 AND j.lease_until > clock_timestamp()))
        RETURNING j.id, j.sequence, j.dispatch_expires_at
      ), audit AS (
        INSERT INTO agent_job_event(session_id, sequence, state, kind)
        SELECT id, sequence, 'running', 'state' FROM issued RETURNING session_id
      )
      SELECT dispatch_expires_at FROM issued JOIN audit ON issued.id = audit.session_id
    `, [id, device, operation, model, hashToken(token), this.instance, adapter]);
    if (!grant) {
      // Negada pela política (dispositivo pausado, operação ou modelo fora da lista, IA desligada no workspace): a tarefa pendente
      // termina como negada e o texto sai da memória; nada é enviado ao modelo.
      const { rows: [refused] } = await this.db.query<{ session_id: string }>(`
        WITH changed AS (
          UPDATE agent_job SET state = 'denied', sequence = sequence + 1, end_reason = 'policy_denied', finished_at = now()
          WHERE id = $1 AND device_id = $2 AND state = 'pending' AND NOT talkbyte_device_allows(device_id, 'generate', model, adapter)
          RETURNING id, sequence, state, end_reason
        )
        INSERT INTO agent_job_event (session_id, sequence, state, kind, reason) SELECT id, sequence, state, 'state', end_reason FROM changed RETURNING session_id
      `, [id, device]);
      if (refused) this.finish(id);
      return;
    }
    this.clearPrompt(id);
    return { token, expiresAt: grant.dispatch_expires_at.getTime() };
  }

  async consumeDispatchGrant(id: string, device: string, operation: string, model: string, token: string, adapter = 'ollama') {
    const result = await this.db.query(`
      WITH permitted AS MATERIALIZED (
        SELECT id FROM device WHERE id = $2 AND revoked_at IS NULL FOR UPDATE
      )
      UPDATE agent_job j SET dispatch_hash = NULL, dispatched_at = clock_timestamp()
      FROM permitted d WHERE j.id = $1 AND j.device_id = d.id AND j.operation = $3 AND j.model = $4 AND j.adapter = $7
        AND j.state = 'running' AND j.dispatch_hash = $5 AND j.dispatched_at IS NULL
        AND j.dispatch_expires_at > clock_timestamp() AND j.expires_at > clock_timestamp() AND talkbyte_device_allows(j.device_id, 'generate', j.model, j.adapter)
        AND ($6::text IS NULL OR (j.owner_instance = $6 AND j.lease_until > clock_timestamp()))
    `, [id, device, operation, model, hashToken(token), this.instance, adapter]);
    return result.affectedRows === 1;
  }

  async apply(id: string, device: string, action: string, sequence: number, text: string) {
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
        const { rows: [job] } = await tx.query<{ sequence: number }>(`
          WITH permitted AS MATERIALIZED (
            SELECT id FROM device WHERE id = $2 AND revoked_at IS NULL FOR UPDATE
          ), changed AS (
            UPDATE agent_job j SET state = $4, sequence = j.sequence + 1, output_bytes = j.output_bytes + $5,
              end_reason = $8, finished_at = CASE WHEN $8::text IS NULL THEN NULL ELSE now() END
            FROM permitted d WHERE j.id = $1 AND j.device_id = d.id AND j.state = $3 AND j.expires_at > now()
              AND ($10::text IS NULL OR (j.owner_instance = $10 AND j.lease_until > clock_timestamp()))
              AND ($8::text IS DISTINCT FROM 'bridge_reported_not_started' OR j.dispatched_at IS NULL)
              AND ($8::text IS DISTINCT FROM 'bridge_stopped_before_provider' OR j.output_bytes = 0)
              AND ($9::boolean = false OR j.dispatched_at IS NOT NULL)
              AND (NOT $6::boolean OR (j.sequence + 1 = $7 AND j.sequence < 512 AND j.output_bytes + $5 <= 65536))
            RETURNING j.id, j.sequence, j.state
          )
          INSERT INTO agent_job_event (session_id, sequence, state, kind, reason)
          SELECT id, sequence, state, CASE WHEN $6 THEN 'text' ELSE 'state' END, $8 FROM changed
          RETURNING sequence
        `, [id, device, from, to, bytes, isText, isText ? sequence : 0, reason, requiresDispatch, this.instance]);
        if (!job) return false;
        if (isText) {
          cachedSequence = job.sequence;
          this.payloads.get(id)?.text.set(job.sequence, text);
        }
        if (action === 'completed') {
          const chunks = [...this.payloads.get(id)?.text ?? []].sort(([a], [b]) => a - b);
          await storeResponse(tx, id, chunks.map(([, chunk]) => chunk).join(''));
        }
        return true;
      });
      if (changed && !isText) this.finish(id);
      return changed;
    } catch (error) {
      if (cachedSequence !== undefined) this.payloads.get(id)?.text.delete(cachedSequence);
      throw error;
    }
  }

  async cancel(id: string, owner: string, workspace: string) {
    const result = await this.db.query(`
      WITH changed AS (
        UPDATE agent_job SET state = CASE WHEN state = 'pending' THEN 'cancelled' ELSE 'cancelling' END,
          sequence = sequence + 1,
          end_reason = CASE WHEN state = 'pending' THEN 'cancelled_before_start' ELSE NULL END,
          finished_at = CASE WHEN state = 'pending' THEN now() ELSE NULL END
        WHERE id::text = $1 AND owner_id = $2 AND workspace_id = $3
          AND state IN ('pending', 'running') AND expires_at > now()
        RETURNING id, sequence, state, end_reason
      )
      INSERT INTO agent_job_event (session_id, sequence, state, kind, reason)
      SELECT id, sequence, state, 'state', COALESCE(end_reason, 'cancel_requested') FROM changed
    `, [id, owner, workspace]);
    if (result.affectedRows) {
      const { rows: [job] } = await this.db.query<{ state: State }>('SELECT state FROM agent_job WHERE id::text = $1', [id]);
      if (job?.state === 'cancelled') this.finish(id); else this.clearPrompt(id);
    }
    return Boolean(result.affectedRows);
  }

  forgetDevice(device: string, sessions: string[]) {
    this.workers.delete(device);
    this.forget(sessions);
  }

  // Tarefas encerradas por revogação: o texto volátil sai da memória na hora.
  forget(sessions: string[]) {
    for (const id of sessions) this.payloads.delete(id);
  }
}

// A primeira leitura (já autorizada pela rota) é entregue aqui. As seguintes ficam com o agendador central (LiveHub).
export function streamAgentSession(
  db: Database, res: ServerResponse, initial: Session, cursor: number,
  spec: { tokenHash: string; account: string; workspace: string; text: AgentConn['text'] }
) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
  res.write('retry: 1000\n\n');
  if (res.destroyed || res.writableEnded) return;
  for (const event of initial.events) {
    if (event.sequence <= cursor) continue;
    cursor = event.sequence;
    if (!res.write(`id: ${cursor}\nevent: output\ndata: ${JSON.stringify(event)}\n\n`)) return void res.end();
  }
  if (!active.has(initial.state)) return void res.end('event: closed\ndata: {}\n\n');
  liveHub(db).add({ kind: 'agent', res, ...spec, job: initial.id, cursor, validatedAt: Date.now() });
}
