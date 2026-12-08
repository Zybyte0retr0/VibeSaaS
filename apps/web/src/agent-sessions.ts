import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';

const active = new Set(['pending', 'running', 'cancelling']);
export function validLocalModel(model: string) {
  return /^[\w./:-]{1,100}$/.test(model) && !model.toLowerCase().endsWith('-cloud');
}

type State = 'pending' | 'running' | 'cancelling' | 'completed' | 'cancelled' | 'denied' | 'failed' | 'revoked' | 'expired';
type AgentEvent = { sequence: number; state: State; text?: string };
type Session = {
  id: string; owner: string; workspace: string; device: string; model: string; prompt: string;
  state: State; expiresAt: number; retainUntil: number; bytes: number; events: AgentEvent[];
};

export class AgentSessions {
  private sessions = new Map<string, Session>();
  private workers = new Map<string, { model: string; until: number }>();

  sweep() {
    const now = Date.now();
    for (const [device, worker] of this.workers) if (worker.until <= now) this.workers.delete(device);
    for (const [id, job] of this.sessions) {
      if (job.retainUntil <= now) this.sessions.delete(id);
      else if (active.has(job.state) && job.expiresAt <= now) this.record(job, 'expired');
    }
  }

  private record(job: Session, state: State, text?: string) {
    job.state = state;
    if (state !== 'pending') job.prompt = '';
    job.events.push({ sequence: job.events.length + 1, state, ...(text ? { text } : {}) });
  }

  advertise(device: string, model: string) {
    this.sweep();
    if (!this.workers.has(device) && this.workers.size >= 64) return false;
    this.workers.set(device, { model, until: Date.now() + 10_000 });
    return true;
  }

  model(device: string) {
    this.sweep();
    return this.workers.get(device)?.model;
  }

  create(owner: string, workspace: string, device: string, model: string, prompt: string) {
    if (this.model(device) !== model || this.sessions.size >= 128 ||
        [...this.sessions.values()].some(job => active.has(job.state) && (job.device === device || job.owner === owner))) return;
    const id = randomUUID();
    const expiresAt = Date.now() + 90_000;
    const job: Session = { id, owner, workspace, device, model, prompt, state: 'pending', expiresAt,
      retainUntil: expiresAt + 5 * 60_000, bytes: 0, events: [] };
    this.record(job, 'pending');
    this.sessions.set(id, job);
    return id;
  }

  next(device: string, model: string) {
    this.sweep();
    const job = [...this.sessions.values()].find(job => job.device === device && job.model === model && job.state === 'pending');
    if (job) return {
      id: job.id, device, model, prompt: job.prompt, expiresAt: job.expiresAt,
      operation: 'agent.text.generate', version: 1
    };
  }

  forOwner(id: string, owner: string, workspace: string) {
    this.sweep();
    const job = this.sessions.get(id);
    return job?.owner === owner && job.workspace === workspace ? job : undefined;
  }

  state(id: string, device: string) {
    this.sweep();
    const job = this.sessions.get(id);
    return job?.device === device ? job.state : undefined;
  }

  apply(id: string, device: string, action: string, sequence: number, text: string) {
    const state = this.state(id, device);
    const job = this.sessions.get(id);
    if (!job || !state) return false;
    if (action === 'approve' && state === 'pending') this.record(job, 'running');
    else if (action === 'deny' && state === 'pending') this.record(job, 'denied');
    else if (action === 'cancelled' && state === 'cancelling') this.record(job, 'cancelled');
    else if (action === 'failed' && state === 'running') this.record(job, 'failed');
    else if (action === 'completed' && state === 'running') this.record(job, 'completed');
    else if (action === 'text' && state === 'running') {
      const bytes = Buffer.byteLength(text);
      if (sequence !== job.events.length + 1 || !bytes || bytes > 4096 ||
          job.bytes + bytes > 64 * 1024 || job.events.length >= 512) return false;
      job.bytes += bytes;
      this.record(job, 'running', text);
    } else return false;
    return true;
  }

  cancel(id: string, owner: string, workspace: string) {
    const job = this.forOwner(id, owner, workspace);
    if (!job || !['pending', 'running'].includes(job.state)) return false;
    this.record(job, job.state === 'pending' ? 'cancelled' : 'cancelling');
    return true;
  }

  revoke(device: string) {
    this.workers.delete(device);
    for (const job of this.sessions.values()) {
      if (job.device === device && active.has(job.state)) this.record(job, 'revoked');
    }
  }
}

export function streamAgentSession(
  res: ServerResponse, initial: Session, cursor: number, authorize: () => Promise<Session | undefined>
) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
  res.write('retry: 1000\n\n');
  let timer: NodeJS.Timeout;
  function send(job: Session | undefined) {
    if (res.destroyed || res.writableEnded) return;
    if (!job) return res.end('event: closed\ndata: {}\n\n');
    for (const event of job.events) {
      if (event.sequence <= cursor) continue;
      cursor = event.sequence;
      if (!res.write(`id: ${cursor}\nevent: output\ndata: ${JSON.stringify(event)}\n\n`)) return res.end();
    }
    if (!active.has(job.state)) return res.end('event: closed\ndata: {}\n\n');
    timer = setTimeout(() => { void authorize().then(send).catch(() => res.end()); }, 250);
  }
  res.once('close', () => clearTimeout(timer));
  send(initial);
}
