import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Viewer } from './auth.ts';
import { callPage } from './call-views.ts';
import type { CallKind, Calls, IceServer } from './calls.ts';
import { rates } from './limits.ts';
import { Rate } from './rate-limit.ts';
import { callPermissionsPolicy } from './security-headers.ts';
import type { page } from './views.ts';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const peerId = /^[\w-]{22}$/;

export type CallContext = {
  req: IncomingMessage; res: ServerResponse; url: URL; viewer: Viewer; token: string;
  form: (limit?: number) => Promise<URLSearchParams>;
  html: (render: ReturnType<typeof page>) => void;
  fail: (status: number, message: string, retryAfter?: number) => Error;
};

// Rotas da ligação. O server.ts já conferiu sessão e, nos POST, a origem; cada operação confere o acesso de novo (calls.ts).
export function callRoutes(calls: Calls, ice: IceServer[]) {
  const rate = { join: new Rate(rates.callJoin), signal: new Rate(rates.callSignal), state: new Rate(rates.callState) };
  return async ({ req, res, url, viewer, token, form, html, fail }: CallContext) => {
    const path = url.pathname, account = viewer.id;
    const unavailable = () => fail(404, 'Ligação indisponível.');
    const json = (body: unknown) => void res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
    const limit = (bucket: Rate) => {
      const wait = bucket.wait(account);
      if (wait) throw fail(429, 'Muitos pedidos da ligação. Aguarde um instante.', wait);
    };
    const room = (source: URLSearchParams): { kind: CallKind; target: string } | undefined => {
      const channel = source.get('channel'), conversation = source.get('conversation');
      const target = channel ?? conversation;
      if ((channel === null) === (conversation === null) || !uuid.test(target!)) return undefined;
      return { kind: channel !== null ? 'channel' : 'direct', target: target! };
    };
    const workspace = url.searchParams.get('workspace') ?? '';
    if (req.method === 'GET' && path === '/call/room') {
      const at = room(url.searchParams);
      const found = at && uuid.test(workspace) && await calls.describe(account, token, workspace, at.kind, at.target);
      if (!found) throw unavailable();
      // Só esta resposta libera o microfone; todas as outras seguem com microphone=().
      res.setHeader('Permissions-Policy', callPermissionsPolicy);
      return html(callPage(workspace, at.kind, at.target, found.title));
    }
    if (req.method === 'GET' && path === '/call/events') {
      const peer = url.searchParams.get('peer');
      if (peer !== null) {
        const cursor = String(req.headers['last-event-id'] ?? '0');
        if (!peerId.test(peer) || !await calls.attach(res, account, token, peer, /^\d{1,12}$/.test(cursor) ? Number(cursor) : 0)) throw unavailable();
        return;
      }
      const at = room(url.searchParams);
      if (!uuid.test(workspace) || !await calls.watch(res, account, token, workspace, at?.kind ?? 'workspace', at?.target ?? null)) throw unavailable();
      return;
    }
    if (req.method !== 'POST' || path === '/call/room' || path === '/call/events') throw fail(404, 'Página não encontrada.');
    const fields = await form(path === '/call/signal' ? 64 * 1024 : 1024);
    if (path === '/call/join') {
      limit(rate.join);
      const at = room(fields);
      const result = at && uuid.test(workspace) ? await calls.join(account, token, workspace, at.kind, at.target) : 'denied';
      if (result === 'denied') throw unavailable();
      if (result === 'full') throw fail(409, 'A ligação está cheia (6 pessoas).');
      if (result === 'busy') throw fail(503, 'O servidor está com muitas ligações. Tente daqui a pouco.', 30);
      return json({ ...result, iceServers: ice });
    }
    if (path === '/call/decline') {
      limit(rate.state);
      const conversation = fields.get('conversation') ?? '';
      if (!uuid.test(workspace) || !uuid.test(conversation) || !await calls.decline(account, token, workspace, conversation)) throw unavailable();
      return json({ ok: true });
    }
    const peer = fields.get('peer') ?? '';
    if (!peerId.test(peer)) throw unavailable();
    if (path === '/call/leave') {
      if (!calls.leave(account, peer)) throw unavailable();
      return json({ ok: true });
    }
    if (path === '/call/signal') {
      limit(rate.signal);
      const to = fields.get('to') ?? '';
      const result = peerId.test(to) ? await calls.signal(account, token, peer, to, fields.get('type') ?? '', fields.get('data') ?? '') : 'denied';
      if (result === 'invalid') throw fail(400, 'Sinalização inválida.');
      if (result === 'denied') throw unavailable();
      return json({ ok: true });
    }
    limit(rate.state);
    if (path === '/call/mute') {
      if (!await calls.mute(account, token, peer, fields.get('muted') === '1')) throw unavailable();
      return json({ ok: true });
    }
    const state = await calls.alive(account, token, peer);
    return json(state === 'ok' ? { ok: true } : { gone: state });
  };
}
