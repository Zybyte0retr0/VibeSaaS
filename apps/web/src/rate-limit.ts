// Janela deslizante em memória (processo único, como o restante). A memória é limitada: no máximo `maxKeys` chaves; ao encher,
// saem primeiro as vencidas e depois a usada há mais tempo. Cada chave guarda no máximo `max` marcas.
import { isIP } from 'node:net';

export class Limiter {
  private hits = new Map<string, number[]>();
  private pruned = 0;
  private max: number;
  private windowMs: number;
  private maxKeys: number;
  constructor(max: number, windowMs: number, maxKeys = 10_000) { this.max = max; this.windowMs = windowMs; this.maxKeys = maxKeys; }
  get size() { return this.hits.size; }
  private live(key: string, now: number) {
    const list = (this.hits.get(key) ?? []).filter(at => at > now - this.windowMs);
    if (!list.length) this.hits.delete(key);
    return list;
  }
  // Recoloca a chave no fim da fila de descarte.
  private save(key: string, list: number[], now: number) {
    this.hits.delete(key);
    if (this.hits.size >= this.maxKeys) {
      // A varredura completa roda no máximo uma vez por segundo: sob enxurrada de chaves novas o custo por pedido fica constante.
      if (now - this.pruned >= 1000) {
        this.pruned = now;
        for (const [other, marks] of this.hits) if (marks[marks.length - 1] <= now - this.windowMs) this.hits.delete(other);
      }
      for (const other of this.hits.keys()) {
        if (this.hits.size < this.maxKeys) break;
        this.hits.delete(other);
      }
    }
    this.hits.set(key, list);
  }
  blocked(key: string, now = Date.now()) { return this.live(key, now).length >= this.max; }
  /** Segundos até caber mais uma marca; 0 quando já cabe. Não grava nada. */
  retryAfter(key: string, now = Date.now()) {
    const list = this.live(key, now);
    return list.length < this.max ? 0 : Math.max(1, Math.ceil((list[0] + this.windowMs - now) / 1000));
  }
  take(key: string, now = Date.now()) {
    const list = this.live(key, now);
    const free = list.length < this.max;
    this.save(key, free ? [...list, now] : list, now);
    return free;
  }
  /** Devolve a marca mais recente (a tentativa reservada terminou bem e não deve contar). */
  refund(key: string) {
    const list = this.hits.get(key);
    list?.pop();
    if (list && !list.length) this.hits.delete(key);
  }
  reset(key: string) { this.hits.delete(key); }
}

export type Window = readonly [max: number, windowMs: number];

/** Rajada e teto sustentado juntos: várias janelas sobre a mesma chave. Pedido recusado não conta. */
export class Rate {
  private rules: Limiter[];
  constructor(windows: readonly Window[]) { this.rules = windows.map(([max, ms]) => new Limiter(max, ms)); }
  retryAfter(key: string, now = Date.now()) { return Math.max(...this.rules.map(rule => rule.retryAfter(key, now))); }
  /** 0 = permitido (e contado); senão, os segundos de espera. */
  wait(key: string, now = Date.now()) {
    const wait = this.retryAfter(key, now);
    if (!wait) for (const rule of this.rules) rule.take(key, now);
    return wait;
  }
  refund(key: string) { for (const rule of this.rules) rule.refund(key); }
}

// Chave de limite por endereço: IPv6 conta por /64 (um único cliente costuma ter o bloco inteiro). O endereço chega já resolvido
// (client-ip.ts: X-Forwarded-For só vale de proxy declarado em TALKBYTE_TRUSTED_PROXIES).
export function ipKey(address: string) {
  if (isIP(address) !== 6) return address;
  const [head, tail = ''] = address.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = address.includes('::') ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return groups.slice(0, 4).map(group => group.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}
