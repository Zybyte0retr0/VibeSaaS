import { randomUUID } from 'node:crypto';

type Meter = { cycle: number; observedAt: number; state: string; device: string };
export type Notice = { id: string; device: string; provider: string; model: string; at: number; unread: boolean };

// A paired Bridge reports observations, never prompts, balances, or provider credentials.
// The notification channel cannot register a worker or authorize execution.
export class AgentNotices {
  private meters = new Map<string, Meter>();
  private notices: Notice[] = [];

  report(device: string, fields: URLSearchParams, now = Date.now()) {
    const provider = fields.get('provider') ?? '';
    const model = fields.get('model') ?? '';
    const state = fields.get('state') ?? '';
    const observedAt = Number(fields.get('observedAt'));
    const cycle = Number(fields.get('cycle'));
    if (fields.size !== 5 || !/^[a-z][a-z0-9-]{0,31}$/.test(provider) || !/^[\w./:-]{1,100}$/.test(model)
      || !['limited', 'available'].includes(state) || !Number.isSafeInteger(cycle) || cycle < 1
      || !Number.isSafeInteger(observedAt) || observedAt > now || observedAt < now - 60000) return false;
    for (const [id, entry] of this.meters) if (entry.observedAt < now - 86400000) this.meters.delete(id);
    const key = JSON.stringify([device, provider, model]);
    const previous = this.meters.get(key);
    if (previous && (observedAt <= previous.observedAt || cycle < previous.cycle)) return false;
    if (!previous && (this.meters.size >= 1024 ||
      Array.from(this.meters.values()).filter(item => item.device === device).length >= 32)) return false;
    if (previous?.cycle === cycle && previous.state === 'available' && state === 'limited') return false;
    this.meters.set(key, { device, cycle, observedAt, state });
    if (previous?.cycle === cycle && previous.state === 'limited' && state === 'available') {
      this.notices.unshift({ id: randomUUID(), device, provider, model, at: now, unread: true });
      this.notices = this.notices.slice(0, 512);
    }
    return true;
  }

  // Última observação do Bridge (até 24 horas) diz que a cota desta IA acabou.
  limited(device: string, provider: string, model: string, now = Date.now()) {
    const entry = this.meters.get(JSON.stringify([device, provider, model]));
    return Boolean(entry && entry.state === 'limited' && entry.observedAt >= now - 86400000);
  }

  list(devices: Set<string>) {
    return this.notices.filter(item => devices.has(item.device) && item.at > Date.now() - 86400000);
  }

  read(devices: Set<string>, id: string) {
    const item = this.list(devices).find(item => item.id === id);
    if (item) item.unread = false;
    return Boolean(item);
  }

  forget(device: string) {
    this.notices = this.notices.filter(item => item.device !== device);
    for (const [id, entry] of this.meters) if (entry.device === device) this.meters.delete(id);
  }
}
