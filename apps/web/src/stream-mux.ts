import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { streamCaps } from './limits.ts';

// Um fluxo SSE físico por navegador, com vários canais dentro. O HTTP/1.1 limita 6 conexões por origem: cada aba abrindo os próprios
// EventSource esgota a cota e tudo para. Cada canal é a mesma rota de sempre (/events, /agent/events...), executada por inteiro numa
// resposta virtual: autorização, cursor, isolamento por conta, vínculo de aparelho e revalidação em lote continuam num só lugar.
// Quadros: event "up" (canal aberto), "c" ([canal, texto SSE original]), "down" ([canal, status]) e "end" (o servidor encerrou o canal).

const allowed = /^\/(?:events|direct\/events|threads\/events|agent\/events|agent\/limits\/events|remote\/events|posts\/events|call\/events|communities\/[0-9a-f-]{36}\/rooms\/[0-9a-f-]{36}(?:\/threads\/\d{1,18})?\/events)$/;
export const maxChannels = 16;
export const maxStreamsPerAccount = 12;
export const maxChannelsPerAccount = 64;
const maxBuffered = 1 << 20;

/** Respostas virtuais: os limites por conexão das rotas não se aplicam (o multiplexador tem o próprio orçamento). */
export const virtualResponses = new WeakSet<object>();
/** Pedidos virtuais: a rotação de sessão já aconteceu no pedido físico, que é quem consegue entregar o cookie novo. */
export const virtualRequests = new WeakSet<object>();

export type Channel = { id: string; url: URL; cursor: string };

export function parseChannels(params: URLSearchParams): Channel[] | undefined {
  const ids = params.getAll('s'), urls = params.getAll('u'), cursors = params.getAll('c');
  if (!ids.length || ids.length > maxChannels || urls.length !== ids.length || cursors.length !== ids.length || new Set(ids).size !== ids.length) return undefined;
  const channels: Channel[] = [];
  for (let index = 0; index < ids.length; index++) {
    const id = ids[index], raw = urls[index], cursor = cursors[index];
    if (!/^\d{1,9}$/.test(id) || !/^\/(?!\/)/.test(raw) || !/^\d{0,19}$/.test(cursor)) return undefined;
    const url = new URL(raw, 'http://local.invalid');
    if (url.host !== 'local.invalid' || !allowed.test(url.pathname)) return undefined;
    // Retomada: o cursor do canal vale como Last-Event-ID e substitui o "after" da montagem da página.
    if (cursor && url.searchParams.has('after')) url.searchParams.set('after', cursor);
    channels.push({ id, url, cursor });
  }
  return channels;
}

// O mínimo de ServerResponse que as rotas de stream e o LiveHub usam.
class VirtualResponse extends EventEmitter {
  statusCode = 200;
  headersSent = false;
  writableEnded = false;
  destroyed = false;
  private live = false;
  private closed = false;
  private readonly headers = new Map<string, unknown>();
  private readonly real: ServerResponse;
  private readonly id: string;
  private readonly done: () => void;

  constructor(real: ServerResponse, id: string, done: () => void) {
    super();
    this.real = real;
    this.id = id;
    this.done = done;
  }

  // Quem pedir "close" depois do fechamento ainda é avisado: nenhum contador fica preso.
  override once(event: string | symbol, listener: (...args: unknown[]) => void) {
    if (event === 'close' && this.closed) {
      queueMicrotask(listener);
      return this;
    }
    return super.once(event, listener);
  }
  setHeader(name: string, value: unknown) { this.headers.set(name.toLowerCase(), value); return this; }
  getHeader(name: string) { return this.headers.get(name.toLowerCase()); }
  writeHead(status: number, headers: Record<string, string> = {}) {
    this.statusCode = status;
    for (const [name, value] of Object.entries(headers)) this.setHeader(name, value);
    this.headersSent = true;
    this.live = status === 200 && String(this.getHeader('content-type') ?? '').startsWith('text/event-stream');
    this.send('event: ' + (this.live ? 'up' : 'down') + `\ndata: ${JSON.stringify(this.live ? this.id : [this.id, status])}\n\n`);
    return this;
  }
  write(chunk: string) {
    if (this.destroyed || this.writableEnded) return false;
    // Corpo de erro ou de página nunca passa: só quadros de um canal aberto.
    if (this.live) this.send(`event: c\ndata: ${JSON.stringify([this.id, chunk])}\n\n`);
    return this.real.writableLength < maxBuffered;
  }
  end(chunk?: string) {
    if (this.writableEnded || this.destroyed) return this;
    if (chunk && this.live) this.write(chunk);
    this.writableEnded = true;
    if (this.live) this.send(`event: end\ndata: ${JSON.stringify(this.id)}\n\n`);
    this.close();
    return this;
  }
  destroy() {
    if (this.destroyed || this.writableEnded) return this;
    this.destroyed = true;
    this.send(`event: end\ndata: ${JSON.stringify(this.id)}\n\n`);
    this.close();
    return this;
  }
  /** A conexão física caiu (aba fechada): libera o canal sem escrever nada. */
  drop() {
    if (this.closed) return;
    this.destroyed = true;
    this.close();
  }
  private send(frame: string) { if (!this.real.destroyed && !this.real.writableEnded) this.real.write(frame); }
  private close() {
    if (this.closed) return;
    this.closed = true;
    queueMicrotask(() => { this.emit('close'); this.done(); });
  }
}

export function streamMux(route: (req: IncomingMessage, res: ServerResponse) => Promise<unknown>) {
  const accounts = new Map<string, { streams: number; channels: number }>();
  let total = 0; // canais virtuais abertos no processo
  return async (req: IncomingMessage, res: ServerResponse, url: URL, account: string | undefined, cookie: (value: string) => string) => {
    const channels = parseChannels(url.searchParams);
    if (!channels) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Canais inválidos.');
      return;
    }
    const used = account ? accounts.get(account) ?? { streams: 0, channels: 0 } : undefined;
    if (account && used && (used.streams >= maxStreamsPerAccount || used.channels + channels.length > maxChannelsPerAccount)) {
      res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '5' }).end('Limite de conexões atingido.');
      return;
    }
    if (account && total + channels.length > streamCaps.channels) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '10' }).end('Servidor ocupado. Tente novamente.');
      return;
    }
    if (res.destroyed) return;
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    if (!account || !used) {
      for (const channel of channels) res.write(`event: down\ndata: ${JSON.stringify([channel.id, 401])}\n\n`);
      res.end();
      return;
    }
    accounts.set(account, used);
    used.streams++;
    used.channels += channels.length;
    total += channels.length;
    const open = new Set<VirtualResponse>();
    let opening = true;
    res.once('close', () => {
      for (const channel of open) channel.drop();
      used.streams--;
      used.channels -= channels.length;
      total -= channels.length;
      if (!used.streams) accounts.delete(account);
    });
    for (const channel of channels) {
      if (res.destroyed) return;
      const virtual: VirtualResponse = new VirtualResponse(res, channel.id, () => {
        open.delete(virtual);
        // Sem canal vivo não há por que segurar a conexão.
        if (!open.size && !opening) res.end();
      });
      const headers = { ...req.headers, accept: 'text/event-stream' } as IncomingMessage['headers'];
      delete headers['last-event-id'];
      if (channel.cursor) headers['last-event-id'] = channel.cursor;
      if (headers.cookie) headers.cookie = cookie(headers.cookie);
      const request = { method: 'GET', url: channel.url.pathname + channel.url.search, headers, socket: req.socket, destroyed: false };
      virtualRequests.add(request);
      virtualResponses.add(virtual);
      open.add(virtual);
      try {
        await route(request as unknown as IncomingMessage, virtual as unknown as ServerResponse);
      } catch {
        console.error('Falha ao abrir um canal do fluxo.');
        if (!virtual.headersSent) virtual.writeHead(500);
      }
      // Recusado: a rota respondeu sem abrir o canal.
      if (virtual.statusCode !== 200 || !String(virtual.getHeader('content-type') ?? '').startsWith('text/event-stream')) {
        virtual.drop();
        open.delete(virtual);
      }
    }
    opening = false;
    if (!open.size) res.end();
  };
}
