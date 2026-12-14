import { createHash, timingSafeEqual } from 'node:crypto';
import { isTheme, saveTheme, themes } from './themes.ts';
import {
  CommunityError, createCommunity, createRoom, decideReport, getCommunity, history, joinCommunity, leaveCommunity, listBlocks,
  listCommunities, listMembers, listRooms, moderate, moderationActions, moderationQueue, myReports, readable, removeMessage,
  reportCommunity, reportDecisions, sendCommunityMessage, setBlock, setVisibility, type ModerationAction, type ReportDecision
} from './communities.ts';
import { communityEvents } from './community-live.ts';
import { blocksPage, catalogPage, joinPage, membersPage, moderationPage, roomPage } from './community-views.ts';
import { deliverDue, parseSubscription, subscribe, unsubscribe, type PushConfig, type Transport } from './web-push.ts';
import { notificationPreferences, parsePreferences, savePreferences } from './notifications.ts';
import { purgeChatBatch, readChat, setRetention } from './agent-chats.ts';
import { askPermission, takePermission, pendingCards, touchPhone, decidePermission, ownsAttempt } from './agent-approvals.ts';
import { parseFolders, syncFolders, revokeFolder, listFolders } from './agent-folders.ts';
import { RemoteRateError, remoteOriginAllowed, approvalHistory } from './remote-guard.ts';
import { retireLinks, issueLink, redeemLink, linkedDevices, revokeLink, pendingLink, confirmLink } from './device-link.ts';
import { noticesPage, mobilePage, approvalHistoryPage } from './views.ts';
import { announce, listConnections, manageConnection } from './agent-connections.ts';
import { workspaceEvents, currentStream } from './workspace-events.ts';
import { insertWorkspace, selectWorkspace } from './workspaces.ts';
import { findProfile, editProfile, insertAccount, normalizeUsername, PublicCodeExhausted, validNickname, type Profile } from './identity.ts';
import { profilePage, settingsPage, workspacesPage } from './views.ts';
import { AgentNotices } from './agent-notices.ts';
import { DatabaseUnavailable } from './database.ts';
import { createFeedSource, exportFeedFavorites, importFeed, InvalidFeed, listFeed, parseAtom, parseRss, removeFeedSource, setFeedFavorite } from './feed.ts';
import { cancelRemoteSession, createRemoteSession, isRemoteAction, listRemoteSessions, remoteDeviceSession, transitionRemoteSession } from './remote-sessions.ts';
import { streamRemoteSession } from './remote-stream.ts';
import { cancelBridgeRequest, decideBridgeRequest, listBridgeRequests, nextBridgeRequest, requestBridgeStatus } from './bridge-requests.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { listDirect, readDirect, sendDirect, startDirect, streamDirect } from './direct.ts';
import { directPage, threadPage } from './views.ts';
import { readChannelThread, sendChannelReply, streamChannelThread } from './threads.ts';
import { createChannel, sendChannelMessage } from './messages.ts';
import { createSession, getViewer, hashPassword, hashToken, verifyPassword, permits, roles, type InviteRole } from './auth.ts';
import type { Database } from './database.ts';
import { AgentSessions, agentCursor, streamAgentSession, validLocalModel } from './agent-sessions.ts';
import { getBridgeIdentity, heartbeat, listDevices, newPairing, pairDevice, revokeDevice } from './bridge.ts';
import { openStream, validCursor } from './live.ts';
import { acceptInvite, changeMember, createInvite, listCollaboration, revokeAccess } from "./collaboration.ts";
import { integrationsPage, agentPage, accessPage, authPage, devicesPage, feedPage, remotePage, workspacePage, type Channel, type Message } from './views.ts';

const publicDirectory = new URL(
  import.meta.url.endsWith('.ts') ? '../public/' : '../../../../apps/web/public/',
  import.meta.url
);
const assets = new Map([
  ['/style.css', ['style.css', 'text/css']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
  ['/system-theme.js', ['system-theme.js', 'text/javascript']],
  ['/pwa-client.js', ['pwa-client.js', 'text/javascript']],
  ['/pwa-offline.js', ['pwa-offline.js', 'text/javascript']],
  ['/pwa/offline.html', ['pwa/offline.html', 'text/html']],
  ['/pwa/offline.css', ['pwa/offline.css', 'text/css']],
  ['/pwa/icon-180.png', ['pwa/icon-180.png', 'image/png']],
  ['/pwa/icon-192.png', ['pwa/icon-192.png', 'image/png']],
  ['/pwa/icon-512.png', ['pwa/icon-512.png', 'image/png']],
  ['/panels.js', ['panels.js', 'text/javascript']],
  ['/live.js', ['live.js', 'text/javascript']],
  ['/limits.js', ['limits.js', 'text/javascript']],
  ['/agent-approvals.js', ['agent-approvals.js','text/javascript']],
  ['/folders.js', ['folders.js','text/javascript']],
  ['/mobile.js', ['mobile.js','text/javascript']],
  ['/chat-history.js', ['chat-history.js','text/javascript']],
  ['/agent.js', ['agent.js', 'text/javascript']],
  ['/remote.js', ['remote.js', 'text/javascript']],
  ['/community.js', ['community.js', 'text/javascript']]
]);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

class HttpError extends Error {
  constructor(public status: number, message: string, public retryAfter?: number) { super(message); }
}

function redirect(res: ServerResponse, location: string) {
  res.writeHead(303, { Location: location }).end();
}

function sessionCookie(value: string, maxAge: number, secure: boolean) {
  return `tb_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

async function form(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
    throw new HttpError(415, 'Formato de formulário inválido.');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 32_768) throw new HttpError(413, 'Formulário muito grande.');
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

function isUniqueViolation(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

export function createTalkByteServer(db: Database, publicOrigin?: string, desktopKey?: string, verifiedRelays:ReadonlySet<string>=new Set(), verifiedMeters:ReadonlySet<string>=new Set(),
  push?: PushConfig, pushTransport?: Transport, verifiedNative:ReadonlySet<string>=new Set()) {
  const agents = new AgentSessions(db);
  const notices = new AgentNotices(db,verifiedMeters);
  const bindStream = workspaceEvents(db, id=>agents.forgetLink(id));
  const communityStream = communityEvents(db);
  const streams = new Map<string, number>();
  const attempts = new Map<string, { count: number; until: number }>();
  function reserveMessageStream(account: string, res: ServerResponse) {
    const current = streams.get(account) ?? 0;
    if (current >= 4) throw new HttpError(429, 'Limite de conexões atingido.');
    streams.set(account, current + 1);
    res.once('close', () => {
      const remaining = (streams.get(account) ?? 1) - 1;
      if (remaining) streams.set(account, remaining);
      else streams.delete(account);
    });
  }
  function limitAuth(ip: string) {
    const now = Date.now();
    for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
    const entry = attempts.get(ip) ?? { count: 0, until: now + 60_000 };
    if (entry.count >= 15) throw new HttpError(429, 'Aguarde um minuto e tente novamente.');
    entry.count++;
    attempts.set(ip, entry);
  }

  // Constant-time check of the ephemeral desktop credential (digests have equal length).
  const desktopDigest = desktopKey ? createHash('sha256').update(desktopKey).digest() : undefined;
  const desktopKeyMatches = (given: string | string[] | undefined) => Boolean(desktopDigest) && typeof given === 'string' &&
    timingSafeEqual(createHash('sha256').update(given).digest(), desktopDigest!);
  const dummyPassword = hashPassword('dummy-password-for-timing');
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (desktopKey && (!desktopKeyMatches(req.headers['x-talkbyte-desktop']) ||
        req.headers.host !== `127.0.0.1:${req.socket.localPort}`)) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Native form POSTs must retain their same-origin Origin for CSRF validation.
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self'; worker-src 'self'; manifest-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    try {
      const origin = publicOrigin ?? `http://${req.headers.host}`;
      const url = new URL(req.url ?? '/', origin);
      const path = url.pathname;
      const method = req.method;
      const secure = origin.startsWith('https://');
      const bridgeApi = [
        '/api/bridge/v1/link/next','/api/bridge/v1/link/decide',
        '/api/bridge/v1/pair', '/api/bridge/v1/heartbeat',
        '/api/bridge/v1/requests/next', '/api/bridge/v1/requests/decide',
        '/api/bridge/v1/sessions/next', '/api/bridge/v1/sessions/transition'
      ].includes(path);
      const agentApi = ['/api/bridge/v1/agent/approval','/api/bridge/v1/agent/decision','/api/bridge/v1/agent/announce', '/api/bridge/v1/agent/limit', '/api/bridge/v1/agent/next', '/api/bridge/v1/agent/state', '/api/bridge/v1/agent/event',
        '/api/bridge/v1/agent/grant', '/api/bridge/v1/agent/dispatch', '/api/bridge/v1/agent/folders'].includes(path);
      if ((method === 'PUT' || (method === 'POST' && !bridgeApi && !agentApi)) && req.headers.origin !== origin) {
        throw new HttpError(403, 'Origem do formulário inválida.');
      }
      const asset = assets.get(path);
      if (method === 'GET' && asset) {
        const [file, contentType] = asset;
        const body = await readFile(new URL(file, publicDirectory));
        if (path === '/manifest.webmanifest') {
          const choice = url.searchParams.get('theme');
          const canvas = themes[isTheme(choice) ? choice : 'classic'].canvas;
          res.writeHead(200, { 'Content-Type': contentType }).end(JSON.stringify({
            ...JSON.parse(body.toString()), theme_color: canvas, background_color: canvas
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': contentType.startsWith('image/') ? contentType : contentType + '; charset=utf-8' }).end(body);
        return;
      }
      if (method === 'GET' && path === '/health') {
        await db.query('SELECT 1');
        res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"ok"}');
        return;
      }

      if (method === 'POST' && agentApi) {
        const fields = await form(req);
        const credential = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1];
        const device = credential && await getBridgeIdentity(db, credential);
        if (!device) throw new HttpError(401, 'Dispositivo indisponível.');
        if (path.endsWith('/limit')) {
          if (!await notices.report(device.id, fields)) throw new HttpError(400, 'Observação de limite recusada.');
          res.writeHead(204).end();
          return;
        }
        if (path.endsWith('/announce')) {
          const connection = await announce(db, device.id, fields, verifiedRelays, verifiedNative);
          if (!connection) throw new HttpError(409, 'Anúncio recusado.');
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ connection }));
          return;
        }
        if (path.endsWith('/folders')) {
          const folders = parseFolders(fields.get('folders'));
          if (!folders) throw new HttpError(400, 'Lista de pastas inválida.');
          const synced = await syncFolders(db, device.id, folders);
          if (synced === 'conflict') throw new HttpError(409, 'Pasta recusada.');
          if (!synced) throw new HttpError(404, 'Dispositivo indisponível.');
          agents.forgetSessions(synced.stopped);
          res.writeHead(204).end();
          return;
        }
        const connection = fields.get('connection');
        if (connection !== null && !uuid.test(connection)) throw new HttpError(400, 'Conexão inválida.');
        if (path.endsWith('/next')) {
          const model = fields.get('model') ?? '';
          if (!validLocalModel(model)) throw new HttpError(400, 'Modelo inválido.');
          if (!connection && !agents.advertise(device.id, model)) throw new HttpError(429, 'Limite de dispositivos atingido.');
          const job = await agents.next(device.id, model, connection);
          if (!job) res.writeHead(204).end();
          else res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(job));
          return;
        }
        const id = fields.get('id') ?? '';
        const state = uuid.test(id) && await agents.state(id, device.id, connection);
        if (!state) throw new HttpError(404, 'Sessão indisponível.');
        if (path.endsWith('/approval') || path.endsWith('/decision')) {
          if (!connection) throw new HttpError(409,'Conexão necessária.');
          const target={device:device.id,connection,attempt:id};
          if (path.endsWith('/approval')) {
            const approval=await askPermission(db,target,fields.get('ref')??'',fields.get('kind')??'',fields.get('scope')??'');
            if (!approval) throw new HttpError(409,'Pedido recusado.');
            res.writeHead(201,{'Content-Type':'application/json'}).end(JSON.stringify({approval}));
          } else {
            const approval=fields.get('approval')??'';
            if (!uuid.test(approval)) throw new HttpError(400,'Pedido inválido.');
            const decision=await takePermission(db,target,approval);
            if (decision===undefined) throw new HttpError(409,'Pedido indisponível.');
            if (!decision) res.writeHead(204).end();
            else res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({decision}));
          }
          return;
        }
        if (path.endsWith('/grant') || path.endsWith('/dispatch')) {
          const operation = fields.get('operation') ?? '';
          const model = fields.get('model') ?? '';
          if (operation !== 'agent.text.generate' || !validLocalModel(model)) throw new HttpError(400, 'Escopo inválido.');
          if (path.endsWith('/grant')) {
            const grant = await agents.issueDispatchGrant(id, device.id, operation, model, connection);
            if (!grant) throw new HttpError(409, 'Concessão recusada.');
            res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(grant));
          } else {
            const token = fields.get('token') ?? '';
            if (!/^[\w-]{43}$/.test(token) || !await agents.consumeDispatchGrant(id, device.id, operation, model, token, connection)) {
              throw new HttpError(409, 'Despacho recusado.');
            }
            res.writeHead(204).end();
          }
          return;
        }
        if (path.endsWith('/state')) {
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ state }));
        } else {
          const action = fields.get('action') ?? '';
          const sequence = Number(fields.get('sequence'));
          if (!await agents.apply(id, device.id, action, sequence, fields.get('text') ?? '', connection)) {
            throw new HttpError(409, 'Evento recusado.');
          }
          res.writeHead(204).end();
        }
        return;
      }

      if (method === 'POST' && bridgeApi) {
        if (path.endsWith('/pair')) {
          limitAuth('bridge:' + (req.socket.remoteAddress ?? 'unknown'));
          const fields = await form(req);
          const code = fields.get('code') ?? '';
          const name = (fields.get('name') ?? '').trim();
          if (!name || name.length > 60 || name.includes('\0') || !/^[\w-]{43}$/.test(code)) {
            throw new HttpError(400, 'Pareamento inválido.');
          }
          const device = await pairDevice(db, code, name);
          if (!device) throw new HttpError(404, 'Pareamento indisponível.');
          res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify(device));
          return;
        }
        const credential = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1];
        if (!credential || !await heartbeat(db, credential)) throw new HttpError(401, 'Dispositivo indisponível.');
        if (path.startsWith('/api/bridge/v1/link/')) {
          const device = await getBridgeIdentity(db,credential);
          if (!device) throw new HttpError(401,'Dispositivo indisponível.');
          if (path.endsWith('/next')) {
            const pending = await pendingLink(db,device.id);
            if (pending) res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(pending));
            else res.writeHead(204).end();
          } else {
            const f = await form(req);
            const id = f.get('id') ?? '';
            const choice = f.get('decision');
            if (!uuid.test(id) || (choice!=='allow' && choice!=='deny') ||
              !await confirmLink(db,device.id,id,choice==='allow')) throw new HttpError(409,'Pedido indisponível.');
            res.writeHead(204).end();
          }
          return;
        }
        if (path === '/api/bridge/v1/sessions/next') {
          const active = await remoteDeviceSession(db, credential);
          if (active) res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(active));
          else res.writeHead(204).end();
          return;
        }
        if (path === '/api/bridge/v1/sessions/transition') {
          const fields = await form(req);
          const id = fields.get('id') ?? '';
          const sequence = fields.get('sequence') ?? '';
          const action = fields.get('action') ?? '';
          if (!uuid.test(id) || !/^[12]$/.test(sequence) || !isRemoteAction(action)) {
            throw new HttpError(400, 'Transição inválida.');
          }
          if (!await transitionRemoteSession(db, credential, id, Number(sequence), action)) {
            throw new HttpError(409, 'Transição indisponível.');
          }
          res.writeHead(204).end();
          return;
        }
        if (path.endsWith('/next')) {
          const entry = await nextBridgeRequest(db, credential);
          if (!entry) throw new HttpError(401, 'Dispositivo indisponível.');
          if (entry.id) {
            res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(entry));
            return;
          }
        }
        if (path.endsWith('/decide')) {
          const fields = await form(req);
          const id = fields.get('id') ?? '';
          const decision = fields.get('decision');
          if (!uuid.test(id) || (decision !== 'approved' && decision !== 'denied')) {
            throw new HttpError(400, 'Decisão inválida.');
          }
          if (!await decideBridgeRequest(db, credential, id, decision)) {
            throw new HttpError(404, 'Solicitação indisponível.');
          }
        }
        res.writeHead(204).end();
        return;
      }

      const token = req.headers.cookie?.match(/(?:^|;\s*)tb_session=([\w-]{43})(?:;|$)/)?.[1] ?? '';
      const viewer = await getViewer(db, token);
      const html = (render: ReturnType<typeof authPage>, status = 200) => {
        const content = render(viewer?.theme ?? 'classic');
        res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }).end(content);
      };
      if (path === '/login' || path === '/register') {
        const mode = path === '/login' ? 'login' : 'register';
        if (viewer) return redirect(res, '/');
        if (method === 'GET') return html(authPage(mode));
        if (method === 'POST') {
          limitAuth(req.socket.remoteAddress ?? 'unknown');
          const fields = await form(req);
          const email = (fields.get('email') ?? '').trim().toLowerCase();
          const password = fields.get('password') ?? '';
          const name = (fields.get('name') ?? '').trim();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 ||
              !password || password.length > 128 ||
              (mode === 'register' && (!name || name.length > 60 || password.length < 12))) {
            return html(authPage(mode, 'Confira os dados do formulário.'), 400);
          }
          let accountId: string;
          if (mode === 'register') {
            const username = (fields.get('username') ?? '').trim();
            if ((username && !normalizeUsername(username)) || !validNickname(name)) {
              return html(authPage(mode, 'Revise o apelido ou o nome de usuário.'), 400);
            }
            const passwordHash = await hashPassword(password);
            try {
              accountId = await db.transaction(async tx => {
                const id = await insertAccount(tx, email, name, passwordHash, username, fields.has('visible'));
                await insertWorkspace(tx, id, `Workspace de ${name}`);
                return id;
              });
            } catch (error) {
              if (error instanceof PublicCodeExhausted) {
                return html(authPage(mode, 'Não foi possível criar a conta agora. Tente novamente.'), 503);
              }
              if (!isUniqueViolation(error)) throw error;
              return html(authPage(mode, 'Não foi possível criar a conta com esses dados.'), 409);
            }
          } else {
            const { rows: [account] } = await db.query<{ id: string; password: string }>(
              'SELECT id, password FROM account WHERE email = $1', [email]
            );
            const matches = await verifyPassword(password, account?.password ?? await dummyPassword);
            if (!account || !matches) return html(authPage(mode, 'E-mail ou senha inválidos.'), 401);
            accountId = account.id;
          }
          const newToken = await createSession(db, accountId);
          res.setHeader('Set-Cookie', sessionCookie(newToken, 86_400, secure));
          return redirect(res, '/');
        }
      }
      if (!viewer) {
        if (method === 'GET' && path === '/') return redirect(res, '/login');
        throw new HttpError(401, 'Entre para continuar.');
      }
      // Bind open tabs to the original login. The opaque context cannot authenticate a request.
      const noticeScope=hashToken('notification-scope:'+token);
      if (path==='/api/notification-preferences' || path==='/api/limit-notices' || path.startsWith('/api/push/')) {
        const expected=req.headers['x-notification-scope'];
        if ((expected!==undefined || method==='PUT') && expected!==noticeScope) {
          throw new HttpError(403,'Sessão alterada. Reabra os avisos.');
        }
        res.setHeader('X-Notification-Scope',noticeScope);
      }
      if (path.startsWith('/api/push/')) {
        // Without a private key file, only push is disabled; the notice room keeps working.
        if (!push) throw new HttpError(404,'Notificações push indisponíveis neste servidor.');
        if (method==='GET' && path==='/api/push/config') {
          res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ publicKey:push.publicKey }));
          return;
        }
        if (method==='POST' && path==='/api/push/subscribe') {
          const value=parseSubscription(await form(req));
          if (!value) throw new HttpError(400,'Inscrição recusada.');
          if (!await subscribe(db,push,viewer.id,token,value)) throw new HttpError(403,'Sessão indisponível.');
          res.writeHead(204).end();
          return;
        }
        if (method==='POST' && path==='/api/push/unsubscribe') {
          if (!await unsubscribe(db,viewer.id,token,(await form(req)).get('installation') ?? '')) throw new HttpError(403,'Sessão indisponível.');
          res.writeHead(204).end();
          return;
        }
        throw new HttpError(404,'Página não encontrada.');
      }
      if (path==='/api/notification-preferences') {
        if (method==='GET') {
          const preferences=await notificationPreferences(db,viewer.id,hashToken(token));
          if (!preferences) throw new HttpError(401,'Entre para continuar.');
          res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(preferences));
          return;
        }
        if (method==='PUT') {
          const values=parsePreferences(await form(req));
          if (!values) throw new HttpError(400,'Preferências inválidas.');
          if (!await savePreferences(db,viewer.id,hashToken(token),values)) throw new HttpError(403,'Sessão indisponível.');
          res.writeHead(204).end();
          return;
        }
        throw new HttpError(405,'Método indisponível.');
      }
      if (method==='GET' && (path==='/notices' || path==='/api/limit-notices')) {
        const inbox=await notices.page(viewer.id,url.searchParams.get('before'));
        if (path==='/notices') return html(noticesPage(inbox,noticeScope));
        res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(inbox));
        return;
      }
      if (method==='PUT' && path==='/api/limit-reminders') {
        if (!await notices.remind(viewer.id,hashToken(token),await form(req))) {
          throw new HttpError(404,'Estimativa indisponível.');
        }
        res.writeHead(204).end();
        return;
      }
      if (method==='POST' && path==='/api/limit-notices/read') {
        if (!await notices.read(viewer.id,(await form(req)).get('id') ?? '',hashToken(token))) {
          throw new HttpError(404,'Aviso indisponível.');
        }
        res.writeHead(204).end();
        return;
      }
      if (method === 'POST' && path === '/logout') {
        const stopped = await db.transaction(async tx => {
          const hash=hashToken(token);
          await tx.query('SELECT token_hash FROM session WHERE token_hash=$1 FOR UPDATE',[hash]);
          const ids=await retireLinks(tx,{sessionHash:hash});
          await tx.query("DELETE FROM session WHERE token_hash=$1 RETURNING pg_notify('talkbyte_access',scope_version::text)", [hash]);
          return ids;
        });
        agents.forgetSessions(stopped);
        res.setHeader('Set-Cookie', sessionCookie('', 0, secure));
        return redirect(res, '/login');
      }

      if (path === '/settings') {
        if (method === 'GET') return html(settingsPage(viewer.theme, url.searchParams.get('saved') === viewer.theme));
        if (method === 'POST') {
          const theme = (await form(req)).get('theme');
          if (!isTheme(theme)) throw new HttpError(400, 'Tema inválido.');
          if (!await saveTheme(db, viewer.id, hashToken(token), theme)) throw new HttpError(403, 'Sessão inválida.');
          return redirect(res, '/settings?saved=' + theme);
        }
      }

      if (path === '/profile') {
        if (method === 'POST') {
          const fields = await form(req);
          try {
            if (!await editProfile(db, viewer.id, token, (fields.get('username') ?? '').trim(),
              (fields.get('name') ?? '').trim(), fields.has('visible'))) throw new HttpError(400, 'Revise o apelido, o usuário e a sessão.');
          } catch (error) {
            if (isUniqueViolation(error)) throw new HttpError(409, 'Usuário indisponível.');
            throw error;
          }
          return redirect(res, '/profile');
        }
        if (method === 'GET') {
          const { rows: [me] } = await db.query<Profile>('SELECT username,name,public_code,discoverable FROM account WHERE id=$1', [viewer.id]);
          const q = url.searchParams.get('q')?.trim();
          if (q) limitAuth('profile:' + viewer.id);
          return html(profilePage(me, q ? await findProfile(db, q, url.searchParams.get('by') === 'code') ?? null : undefined));
        }
      }

      if (path === '/feed' || path.startsWith('/feed/')) {
        const filter = {
          query: (url.searchParams.get('q') ?? '').replaceAll('\0', '').slice(0, 120),
          category: (url.searchParams.get('category') ?? '').replaceAll('\0', '').slice(0, 60),
          favorite: url.searchParams.get('favorites') === '1',
          page: /^[1-9]\d{0,3}$/.test(url.searchParams.get('page') ?? '') ? Number(url.searchParams.get('page')) : 1
        };
        const showFeed = async (status = '', responseStatus = 200) =>
          html(feedPage(await listFeed(db, viewer.id, filter), filter, status, Boolean(desktopKey)), responseStatus);

        if (method === 'GET' && path === '/feed/favorites.json') {
          const after = (url.searchParams.get('after') ?? '').replaceAll('\0', '').slice(0, 2048);
          const data = await exportFeedFavorites(db, viewer.id, after);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="talkbyte-favoritos.json"' }).end(JSON.stringify(data));
          return;
        }
        if (method === 'GET' && path === '/feed') return await showFeed();
        if (method === 'POST' && path === '/feed') {
          const fields = await form(req);
          const source = fields.get('source') || null;
          if (source && !uuid.test(source)) throw new HttpError(404, 'Fonte indisponível.');
          try {
            const parse = fields.get('format') === 'atom' ? parseAtom : parseRss;
            const count = await importFeed(db, viewer.id, parse(fields.get('rss') ?? ''), source);
            if (count === null) throw new HttpError(404, 'Fonte indisponível.');
            return await showFeed(`${count} novas publicações importadas.`);
          } catch (error) {
            if (!(error instanceof InvalidFeed)) throw error;
            return await showFeed(error.message, 400);
          }
        }
        if (method === 'POST' && path === '/feed/sources') {
          const fields = await form(req);
          const name = (fields.get('name') ?? '').trim();
          const category = (fields.get('category') ?? '').trim();
          if (!name || name.length > 80 || category.length > 60 || /\0/.test(name + category)) {
            return await showFeed('Informe um nome válido e uma categoria de até 60 caracteres.', 400);
          }
          if (!await createFeedSource(db, viewer.id, name, category)) {
            return await showFeed('Já existe uma fonte com esse nome.', 409);
          }
          return redirect(res, '/feed');
        }
        if (method === 'POST' && path === '/feed/remove-source') {
          const id = (await form(req)).get('id') ?? '';
          if (!uuid.test(id) || !await removeFeedSource(db, viewer.id, id)) {
            throw new HttpError(404, 'Fonte indisponível.');
          }
          return redirect(res, '/feed');
        }
        if (method === 'POST' && path === '/feed/favorite') {
          const fields = await form(req);
          const entry = fields.get('url') ?? '';
          const favorite = fields.get('favorite');
          if (!entry || entry.length > 2048 || entry.includes('\0') || !['0', '1'].includes(favorite ?? '') ||
              !await setFeedFavorite(db, viewer.id, entry, favorite === '1')) {
            throw new HttpError(404, 'Publicação indisponível.');
          }
          return redirect(res, '/feed');
        }
      }

      if (path === '/communities' || path.startsWith('/communities/') || path === '/community-blocks') {
        const fail = (error: unknown) => {
          if (error instanceof CommunityError) throw new HttpError(error.status, error.message, error.retryAfter);
          throw error;
        };
        if (path === '/community-blocks') {
          if (method === 'POST') {
            const fields = await form(req);
            const target = fields.get('account') ?? '';
            if (!uuid.test(target)) throw new HttpError(404, 'Pessoa indisponível.');
            await setBlock(db, viewer.id, token, target, fields.get('action') === 'block').catch(fail);
            const back = fields.get('back') ?? '';
            return redirect(res, /^\/communities\/[0-9a-f-]{36}(?:\/members)?$/.test(back) ? back : '/community-blocks');
          }
          if (method === 'GET') return html(blocksPage(await listBlocks(db, viewer.id)));
        }
        if (path === '/communities') {
          const filter = {
            q: (url.searchParams.get('q') ?? '').replaceAll('\0', '').trim().slice(0, 80),
            topic: (url.searchParams.get('topic') ?? '').replaceAll('\0', '').trim().slice(0, 40),
            language: (url.searchParams.get('language') ?? '').replaceAll('\0', '').trim().slice(0, 40),
            locale: (url.searchParams.get('locale') ?? '').replaceAll('\0', '').trim().slice(0, 40),
            page: /^[1-9]\d{0,3}$/.test(url.searchParams.get('page') ?? '') ? Number(url.searchParams.get('page')) : 1
          };
          if (method === 'GET') return html(catalogPage(filter, await listCommunities(db, viewer.id, filter)));
          if (method === 'POST') {
            const fields = await form(req);
            try {
              const id = await createCommunity(db, viewer.id, token, {
                name: fields.get('name') ?? '', slug: fields.get('slug') ?? '', description: fields.get('description') ?? '',
                topic: fields.get('topic') ?? '', language: fields.get('language') ?? '', locale: fields.get('locale') ?? '',
                visibility: fields.get('visibility') ?? ''
              });
              return redirect(res, `/communities/${id}`);
            } catch (error) {
              if (!(error instanceof CommunityError)) throw error;
              return html(catalogPage(filter, await listCommunities(db, viewer.id, filter), error.message, true), error.status);
            }
          }
        }
        const match = path.match(/^\/communities\/([0-9a-f-]{36}|[a-z0-9-]{2,48})(?:\/(.*))?$/);
        const found = match && await getCommunity(db, viewer.id, match[1]);
        if (!found) throw new HttpError(404, 'Comunidade indisponível.');
        const { community, membership } = found;
        const id = community.id;
        const rest = match[2] ?? '';
        const base = `/communities/${id}`;
        if (method === 'POST') {
          const fields = await form(req);
          if (rest === 'join') {
            await joinCommunity(db, viewer.id, token, id).catch(fail);
            return redirect(res, base);
          }
          if (rest === 'leave') {
            await leaveCommunity(db, viewer.id, token, id).catch(fail);
            return redirect(res, '/communities');
          }
          if (rest === 'rooms') {
            const room = await createRoom(db, viewer.id, token, id, fields.get('name') ?? '').catch(fail);
            return redirect(res, `${base}/rooms/${room}`);
          }
          if (rest === 'visibility') {
            await setVisibility(db, viewer.id, token, id, fields.get('visibility') ?? '').catch(fail);
            return redirect(res, base);
          }
          if (rest === 'moderation') {
            const target = fields.get('target') ?? '';
            const action = fields.get('action') ?? '';
            if (!uuid.test(target) || !(moderationActions as readonly string[]).includes(action)) throw new HttpError(400, 'Ação inválida.');
            await moderate(db, viewer.id, token, id, target, action as ModerationAction,
              { minutes: Number(fields.get('minutes') ?? 0), version: fields.get('version') ?? '' }).catch(fail);
            return redirect(res, `${base}/moderation`);
          }
          if (rest === 'reports') {
            const message = fields.get('message') ?? undefined;
            const account = fields.get('account') ?? undefined;
            if ((message === undefined) === (account === undefined) || (account !== undefined && !uuid.test(account))) {
              throw new HttpError(400, 'Denúncia inválida.');
            }
            await reportCommunity(db, viewer.id, token, id, { message, account }, fields.get('reason') ?? '').catch(fail);
            return redirect(res, base + '?reported=1');
          }
          const decision = rest.match(/^reports\/([0-9a-f-]{36})\/decision$/);
          if (decision) {
            const choice = fields.get('decision') ?? '';
            if (!uuid.test(decision[1]) || !(reportDecisions as readonly string[]).includes(choice)) throw new HttpError(400, 'Decisão inválida.');
            await decideReport(db, viewer.id, token, id, decision[1], choice as ReportDecision, Number(fields.get('minutes') ?? 0)).catch(fail);
            return redirect(res, `${base}/moderation`);
          }
          const removal = rest.match(/^messages\/(\d{1,18})\/remove$/);
          if (removal) {
            await removeMessage(db, viewer.id, token, id, removal[1]).catch(fail);
            return redirect(res, base);
          }
          const send = rest.match(/^rooms\/([0-9a-f-]{36})\/messages$/);
          if (send) {
            try {
              await sendCommunityMessage(db, viewer.id, token, id, send[1], fields.get('body') ?? '');
              return redirect(res, `${base}/rooms/${send[1]}#composer`);
            } catch (error) {
              if (!(error instanceof CommunityError) || error.status === 404) return fail(error);
              const messages = await history(db, viewer.id, id, send[1]);
              const room = (await listRooms(db, id)).find(item => item.id === send[1]);
              if (!messages || !room) return fail(error);
              if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
              return html(roomPage(viewer.id, community, membership, await listRooms(db, id), room, messages,
                await myReports(db, viewer.id, id), error.message, true), error.status);
            }
          }
          throw new HttpError(404, 'Página não encontrada.');
        }
        if (method !== 'GET') throw new HttpError(405, 'Método não permitido.');
        if (membership.state !== 'active') {
          if (rest) throw new HttpError(404, 'Comunidade indisponível.');
          return html(joinPage(community, membership));
        }
        if (rest === 'members') {
          const members = await listMembers(db, viewer.id, id);
          if (!members) throw new HttpError(404, 'Comunidade indisponível.');
          return html(membersPage(community, members, viewer.id));
        }
        if (rest === 'moderation') {
          const queue = await moderationQueue(db, viewer.id, id);
          if (!queue) throw new HttpError(404, 'Página indisponível.');
          return html(moderationPage(community, queue));
        }
        const roomMatch = rest.match(/^rooms\/([0-9a-f-]{36})(\/events)?$/);
        if (rest && !roomMatch) throw new HttpError(404, 'Página não encontrada.');
        const roomId = await readable(db, viewer.id, id, roomMatch?.[1]);
        if (!roomId) throw new HttpError(404, 'Sala indisponível.');
        if (roomMatch?.[2]) {
          const after = url.searchParams.get('after') ?? req.headers['last-event-id']?.toString() ?? '0';
          if (!validCursor(after)) throw new HttpError(400, 'Cursor inválido.');
          reserveMessageStream(viewer.id, res);
          if (!await communityStream(res, viewer.id, token, id, roomId, after)) throw new HttpError(404, 'Sala indisponível.');
          return;
        }
        const rooms = await listRooms(db, id);
        const room = rooms.find(item => item.id === roomId)!;
        const messages = (await history(db, viewer.id, id, roomId))!;
        return html(roomPage(viewer.id, community, membership, rooms, room, messages, await myReports(db, viewer.id, id),
          url.searchParams.has('reported') ? 'Denúncia registrada. Quem denunciou não é exibido.' : ''));
      }

      if (method === 'POST' && path === '/invites/accept') {
        const code = ((await form(req)).get('code') ?? '').trim();
        const workspace = /^[\w-]{43}$/.test(code) && await acceptInvite(db, viewer.id, token, code);
        if (!workspace) throw new HttpError(404, 'Convite indisponível.');
        return redirect(res, `/?workspace=${workspace}`);
      }

      const selectedWorkspace = url.searchParams.get('workspace');
      if (method === 'POST' && (path === '/workspaces/create' || path === '/workspaces/select')) {
        const fields = await form(req);
        const id = fields.get('workspace') ?? '';
        const create = path === '/workspaces/create';
        if (!create && !uuid.test(id)) throw new HttpError(404, 'Workspace indisponível.');
        const target = await selectWorkspace(db, viewer.id, token, create
          ? { create: fields.get('name') ?? '' } : { select: id });
        if (!target) throw new HttpError(create ? 400 : 404, create ? 'Nome inválido.' : 'Workspace indisponível.');
        return redirect(res, '/?workspace=' + target);
      }
      const access = viewer.active;
      if (method === 'GET' && (path === '/workspaces' || (!access && path === '/' && !selectedWorkspace))) {
        return html(workspacesPage(viewer));
      }
      if (!access || (selectedWorkspace !== null && selectedWorkspace !== access.workspace_id)) {
        throw new HttpError(404, 'Workspace indisponível.');
      }
      const revision = hashToken(viewer.scope + ':' + access.access_version);
      if (url.searchParams.has('v') && url.searchParams.get('v') !== revision) {
        throw new HttpError(404, 'Acesso desatualizado.');
      }
      const workspaceId = access.workspace_id;
      const workspaceQuery = selectedWorkspace ? `&workspace=${workspaceId}` : '';
      const accessLocation = `/access?workspace=${workspaceId}`;
      const accountId = viewer.id;
      if (method === 'GET' && (path === '/events' || path.endsWith('/events'))) {
        const conversation = url.searchParams.get('conversation') ?? '';
        if (path === '/direct/events' && !uuid.test(conversation)) throw new HttpError(404, 'Conversa indisponível.');
        if (!await bindStream(res, viewer, access, token, path === '/direct/events' ? conversation : undefined,
          path === '/agent/events' ? url.searchParams.get('session') || 'invalid' : undefined)) {
          throw new HttpError(404, 'Acesso indisponível.');
        }
      }
      if (method === 'POST' && path === '/workspaces/leave') {
        if (!await changeMember(db, workspaceId, accountId, token, accountId, 'leave')) {
          throw new HttpError(403, 'Não foi possível sair.');
        }
        return redirect(res, '/');
      }

      // Cross-network control stays off until the owner decides. Only the socket address counts.
      if (!remoteOriginAllowed(req.socket.remoteAddress, req.headers) && ((viewer.mobile && (path==='/agent/events' || path==='/agent/history' || path==='/mobile' || path.startsWith('/mobile/')))
          || path==='/mobile/redeem')) {
        throw new HttpError(403,'O controle remoto fora da rede local está desativado.');
      }
      if (path==='/agent/history' && access.role==='owner') {
        const principal = {owner:accountId,workspace:workspaceId,hash:hashToken(token)};
        const chat = url.searchParams.get('chat') ?? '';
        if (!uuid.test(chat)) throw new HttpError(404,'Chat indisponível.');
        if (method==='POST') {
          const fields = await form(req);
          const days = fields.get('days');
          const erase = days==='off' && fields.get('confirm')==='erase';
          if (!erase && !['7','30','90'].includes(days ?? '')) throw new HttpError(400,'Confirme a opção.');
          if (!await setRetention(db,principal,chat,erase ? null : Number(days))) throw new HttpError(404,'Chat indisponível.');
          if (erase) agents.eraseChat(chat);
          res.writeHead(204).end();
          return;
        }
        if (method==='GET') {
          const data = await readChat(db,principal,chat);
          if (!data) throw new HttpError(404,'Chat indisponível.');
          res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(data));
          return;
        }
      }
      if (viewer.mobile && path!=='/agent/events' && path!=='/agent/close' && /^\/(agent|integrations|devices|remote)(\/|$)/.test(path)) {
        throw new HttpError(403,'Use Meus computadores.');
      }
      if (path === '/mobile' || path.startsWith('/mobile/')) {
        if (desktopKey || access.role!=='owner' || (!secure && !['localhost','127.0.0.1','[::1]'].includes(url.hostname))) {
          throw new HttpError(403,'Use o servidor web privado com HTTPS.');
        }
        const principal = {owner:accountId,workspace:workspaceId,hash:hashToken(token)};
        const location = '/mobile?workspace='+workspaceId;
        if (method==='GET' && path==='/mobile/approvals') {
          const cards=await pendingCards(db,principal,url.searchParams.get('chat'),url.searchParams.get('attempt'));
          if (viewer.mobile) await touchPhone(db,principal);
          res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(cards));
          return;
        }
        const render = async (code?:{code:string;expires:number}) => html(mobilePage(location, origin,
          await linkedDevices(db,principal),code,
          viewer.mobile ? await listConnections(db,accountId,workspaceId) : [],
          viewer.mobile ? await agents.forOwner(url.searchParams.get('session') ?? '',accountId,workspaceId,principal.hash,url.searchParams.get('chat')) : undefined, url.searchParams.get('chat'),
          viewer.mobile ? (await listFolders(db,workspaceId,accountId)).filter(folder=>!folder.revoked_at) : []));
        if (method==='GET' && path==='/mobile') return await render();
        if (method==='POST') {
          const f = await form(req);
          const id = f.get('id') ?? '';
          if (path==='/mobile/decide') {
            const attempt=f.get('attempt')??'';
            const choice=f.get('choice')??'';
            const result=uuid.test(id) && uuid.test(attempt) && await decidePermission(db,principal,id,attempt,choice,f.get('chat'));
            if (!result) throw new HttpError(409,'Pedido indisponível.');
            res.writeHead(result.accepted?200:409,{'Content-Type':'application/json'}).end(JSON.stringify(result));
            return;
          }
          if (path==='/mobile/code' && uuid.test(id)) {
            limitAuth('code:'+accountId);
            const code = await issueLink(db,principal,id);
            if (!code) throw new HttpError(404,'Computador indisponível.');
            return await render(code);
          }
          if (path==='/mobile/redeem') {
            limitAuth('link:'+accountId);
            if (!await redeemLink(db,principal,f.get('code') ?? '',f.get('label') ?? '')) {
              throw new HttpError(409,'Código inválido, usado ou expirado.');
            }
            return redirect(res,location);
          }
          if (path==='/mobile/revoke' && uuid.test(id)) {
            const ended=await revokeLink(db,principal,id);
            if (ended) {
              agents.forgetSessions(ended);
              return redirect(res,location);
            }
          }
          if (path==='/mobile/start' && viewer.mobile && uuid.test(id)) {
            const prompt=(f.get('prompt') ?? '').trim();
            const target=(await listConnections(db,accountId,workspaceId)).find(c=>c.id===f.get('connection') && c.ready);
            if (!target || !prompt || Buffer.byteLength(prompt)>4096) throw new HttpError(409,'IA indisponível ou texto inválido.');
            const folder=f.get('folder')||null;
            if (folder!==null && !uuid.test(folder)) throw new HttpError(400,'Pasta inválida.');
            const job=await agents.create(accountId,workspaceId,target.device_id,target.model,prompt,target.id,principal.hash,id,f.get('chat'),folder);
            if (!job) throw new HttpError(409,'Vínculo ou sessão indisponível.');
            return redirect(res,location+'&session='+job);
          }
          if (path==='/mobile/cancel' && viewer.mobile && uuid.test(id) && await agents.cancel(id,accountId,workspaceId,principal.hash,f.get('chat'))) {
            return redirect(res,location+'&session='+id);
          }
          throw new HttpError(404,'Vínculo indisponível.');
        }
      }

      if (path === '/integrations') {
        if (!permits(access.role, 'manage')) throw new HttpError(404, 'Página indisponível.');
        if (method === 'GET') {
          return html(integrationsPage(workspaceId, await listDevices(db, workspaceId, accountId),
            await listConnections(db, accountId, workspaceId), await listFolders(db, workspaceId, accountId)));
        }
        if (method === 'POST') {
          const fields = await form(req);
          const id = fields.get('id') ?? '';
          const action = fields.get('action') ?? '';
          if (!uuid.test(id) || ((action === 'revoke' || action === 'revoke-folder') && fields.get('confirm') !== 'yes')) {
            throw new HttpError(400, 'Confirme a operação.');
          }
          if (action === 'revoke-folder') {
            const stopped = await revokeFolder(db, {owner:accountId,workspace:workspaceId,hash:hashToken(token)}, id);
            if (!stopped) throw new HttpError(404, 'Pasta indisponível.');
            agents.forgetSessions(stopped);
            return redirect(res, '/integrations?workspace=' + workspaceId);
          }
          const stopped = await manageConnection(db,accountId,workspaceId,id,action,hashToken(token));
          if (!stopped) throw new HttpError(404, 'Conexão indisponível.');
          agents.forgetSessions(stopped);
          return redirect(res, '/integrations?workspace=' + workspaceId);
        }
      }

      if (path === '/agent' || path.startsWith('/agent/')) {
        if (!permits(access.role, 'manage')) throw new HttpError(404, 'Página indisponível.');
        const readJob = (id:string) => agents.forOwner(id, accountId, workspaceId, hashToken(token), url.searchParams.get('chat'));
        const location = `/agent?workspace=${workspaceId}`;
        if (method === 'POST' && path === '/agent/close') {
          const fields = await form(req);
          const id = fields.get('id') ?? '';
          const chat = fields.get('chat');
          if (!chat || !(await agents.forOwner(id,accountId,workspaceId,hashToken(token),chat))) {
            throw new HttpError(404,'Conversa indisponível.');
          }
          agents.closeChat(id);
          res.writeHead(204).end();
          return;
        }
        if (method === 'GET' && path === '/agent/approvals/history') {
          if (access.role !== 'owner') throw new HttpError(404, 'Página indisponível.');
          const pageNumber = /^\d{1,4}$/.test(url.searchParams.get('page') ?? '') ? Number(url.searchParams.get('page')) : 0;
          const history = await approvalHistory(db, {owner:accountId,workspace:workspaceId,hash:hashToken(token)}, pageNumber);
          return html(approvalHistoryPage(workspaceId, history, pageNumber));
        }
        if (method === 'GET' && path === '/agent/approvals') {
          const principal = {owner:accountId,workspace:workspaceId,hash:hashToken(token)};
          res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(await pendingCards(db,principal,url.searchParams.get('chat'),url.searchParams.get('attempt'))));
          return;
        }
        if (method === 'POST' && path === '/agent/decide') {
          const principal = {owner:accountId,workspace:workspaceId,hash:hashToken(token)};
          const f = await form(req);
          const id = f.get('id') ?? '';
          const attempt = f.get('attempt') ?? '';
          if (!uuid.test(id) || !uuid.test(attempt) || !['allow','deny'].includes(f.get('choice') ?? '')) throw new HttpError(400,'Decisão inválida.');
          if (!await ownsAttempt(db,principal,attempt)) throw new HttpError(404,'Pedido indisponível.');
          const result = await decidePermission(db,principal,id,attempt,f.get('choice')!,f.get('chat'));
          if (!result) throw new HttpError(409,'Pedido indisponível.');
          res.writeHead(result.accepted?200:409,{'Content-Type':'application/json'}).end(JSON.stringify(result));
          return;
        }
        if (path === '/agent/limits' || path === '/agent/read' || (method === 'GET' && path === '/agent')) {
          const paired = (await listDevices(db, workspaceId, accountId)).filter(device => !device.revoked_at);
          if (method === 'POST' && path === '/agent/read') {
            if (!await notices.read(accountId, (await form(req)).get('id') ?? '', hashToken(token))) throw new HttpError(404, 'Aviso indisponível.');
            return redirect(res, location + '&room=limits');
          }
          const alerts = await notices.page(accountId);
          if (method === 'GET' && path === '/agent/limits') {
            res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(alerts.items.map(({ id, unread }) => ({ id, unread }))));
            return;
          }
          if (path !== '/agent') throw new HttpError(404, 'Página indisponível.');
          const connections = await listConnections(db, accountId, workspaceId);
          const folders = (await listFolders(db, workspaceId, accountId)).filter(folder => !folder.revoked_at);
          const devices = paired.flatMap(device => {
            const model = agents.model(device.id);
            const own = folders.filter(folder => folder.device_id === device.id).map(({id,label}) => ({id,label}));
            const targets = connections.filter(c => c.device_id === device.id && c.enabled && !c.revoked_at).map(c => ({
              id: device.id, connection: c.id, chat:c.chat_id, folders: c.capabilities.includes('approval.relay') ? own : [], resume:c.capabilities.includes('session.resume'), confirm:c.capabilities.includes('cancel.confirm'), state:c.busy ? 'Ocupado' : c.ready ? 'Online' : 'Offline', name: device.name + ' · ' + c.adapter_id + ' · ' + c.instance_label, model:c.model
            }));
            return model ? [...targets, { id:device.id, connection:null, name:device.name, model }] : targets;
          });
          const job = await readJob(url.searchParams.get('session') ?? '');
          const selected = job ? job.device + '|' + job.model + (job.connection ? '|' + job.connection : '') : url.searchParams.get('room');
          return html(agentPage(location, devices, await agents.history(accountId, workspaceId), alerts, noticeScope, selected, revision, job));
        }
        if (method === 'POST' && path === '/agent/start') {
          const fields = await form(req);
          const [id, model, connection, extra] = (fields.get('selection') ?? '').split('|');
          const prompt = (fields.get('prompt') ?? '').trim();
          if (extra !== undefined || (connection !== undefined && !uuid.test(connection)) || !uuid.test(id) || !model || !validLocalModel(model) ||
              !prompt || Buffer.byteLength(prompt) > 4096 ||
              !(await listDevices(db, workspaceId, accountId)).some(device => device.id === id && !device.revoked_at)) {
            throw new HttpError(400, 'Dispositivo, modelo ou solicitação indisponível.');
          }
          const folder = fields.get('folder') || null;
          if (folder !== null && (!uuid.test(folder) || connection === undefined)) throw new HttpError(400, 'Pasta inválida.');
          const job = await agents.create(accountId, workspaceId, id, model, prompt, connection ?? null, hashToken(token), null, fields.get('chat'), folder);
          if (!job) throw new HttpError(409, 'Limite de sessões atingido ou dispositivo indisponível.');
          return redirect(res, `${location}&session=${job}`);
        }
        if (method === 'POST' && path === '/agent/cancel') {
          const fields = await form(req);
          const id = fields.get('id') ?? '';
          if (!await agents.cancel(id, accountId, workspaceId, hashToken(token), fields.get('chat'))) throw new HttpError(404, 'Sessão indisponível.');
          return redirect(res, `${location}&session=${id}`);
        }
        if (method === 'GET' && path === '/agent/events') {
          const id = url.searchParams.get('session') ?? '';
          const job = await readJob(id);
          const header = req.headers['last-event-id'];
          const cursor = job && !Array.isArray(header) && agentCursor(job,url.searchParams,header);
          if (!job || !cursor) throw new HttpError(404, 'Sessão indisponível.');
          reserveMessageStream(accountId, res);
          if (!await currentStream(res)) throw new HttpError(404, 'Sessão indisponível.');
          streamAgentSession(res, job, cursor, async () => {
            const viewer = await getViewer(db, token);
            if (viewer?.id !== accountId || !viewer.access.some(item => item.workspace_id === workspaceId && permits(item.role, 'manage'))) return;
            const currentJob = await readJob(id);
            return await currentStream(res) ? currentJob : undefined;
          });
          return;
        }
      }

      if (path === '/remote' || path.startsWith('/remote/')) {
        if (!permits(access.role, 'manage')) throw new HttpError(404, 'Página indisponível.');
        const location = `/remote?workspace=${workspaceId}`;
        if (method === 'GET' && path === '/remote') {
          return html(remotePage(access, await listDevices(db, workspaceId, accountId),
            await listRemoteSessions(db, workspaceId, accountId), url.searchParams.get('session'), revision));
        }
        if (method === 'POST' && path === '/remote/start') {
          const id = (await form(req)).get('id') ?? '';
          const sessionId = uuid.test(id) && await createRemoteSession(db, workspaceId, accountId, id);
          if (!sessionId) throw new HttpError(409, 'Dispositivo indisponível ou com sessão ativa.');
          return redirect(res, `${location}&session=${sessionId}`);
        }
        if (method === 'POST' && path === '/remote/cancel') {
          const id = (await form(req)).get('id') ?? '';
          if (!uuid.test(id) || !await cancelRemoteSession(db, workspaceId, accountId, id)) {
            throw new HttpError(404, 'Sessão indisponível.');
          }
          return redirect(res, `${location}&session=${id}`);
        }
        if (method === 'GET' && path === '/remote/events') {
          const id = url.searchParams.get('session') ?? '';
          const cursor = req.headers['last-event-id'] ?? '0';
          if (!uuid.test(id) || typeof cursor !== 'string' || !/^[0-3]$/.test(cursor)) {
            throw new HttpError(404, 'Sessão indisponível.');
          }
          const current = streams.get(accountId) ?? 0;
          if (current >= 4) throw new HttpError(429, 'Limite de conexões atingido.');
          streams.set(accountId, current + 1);
          res.once('close', () => {
            const remaining = (streams.get(accountId) ?? 1) - 1;
            if (remaining) streams.set(accountId, remaining);
            else streams.delete(accountId);
          });
          if (!await streamRemoteSession(db, res, token, workspaceId, id, Number(cursor))) {
            throw new HttpError(404, 'Sessão indisponível.');
          }
          return;
        }
      }

      if (path === '/devices' || path.startsWith('/devices/')) {
        if (!permits(access.role, 'manage')) throw new HttpError(404, 'Página indisponível.');
        const renderDevices = async (code?: Awaited<ReturnType<typeof newPairing>>) => html(devicesPage(
          access, await listDevices(db, workspaceId, accountId), await listBridgeRequests(db, workspaceId, accountId), code, Boolean(desktopKey)
        ), code ? 201 : 200);
        if (method === 'GET' && path === '/devices') return await renderDevices();
        if (method === 'POST' && path === '/devices/pair-state') {
          const code = (await form(req)).get('code') ?? '';
          if (!/^[\w-]{43}$/.test(code)) throw new HttpError(400, 'Código inválido.');
          // Only a successful pair consumes a previously issued code. No tokens in URLs.
          const { rows: [pair] } = await db.query<{ remaining: number | null }>(`
            SELECT ceil(extract(epoch FROM p.expires_at - clock_timestamp()))::int AS remaining
            FROM workspace w LEFT JOIN device_pairing p ON p.workspace_id=w.id AND p.token_hash=$3
            WHERE w.id=$1 AND w.owner_id=$2`, [workspaceId, accountId, hashToken(code)]);
          if (!pair) throw new HttpError(404, 'Workspace indisponível.');
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(pair));
          return;
        }
        if (method === 'POST' && path === '/devices/pair') {
          if (desktopKey) throw new HttpError(403, 'Gere o código no servidor web do Bridge.');
          const code = await newPairing(db, workspaceId, accountId);
          if (!code) throw new HttpError(404, 'Workspace indisponível.');
          return await renderDevices(code);
        }
        if (method === 'POST' && (path === '/devices/status' || path === '/devices/cancel-request')) {
          const id = (await form(req)).get('id') ?? '';
          if (!uuid.test(id)) throw new HttpError(404, 'Recurso indisponível.');
          const operation = path.endsWith('/status') ? requestBridgeStatus : cancelBridgeRequest;
          if (!await operation(db, workspaceId, accountId, id)) throw new HttpError(404, 'Recurso indisponível.');
          return redirect(res, `/devices?workspace=${workspaceId}`);
        }
        if (method === 'POST' && path === '/devices/revoke') {
          const id = (await form(req)).get('id') ?? '';
          const revokedJobs = uuid.test(id) && await revokeDevice(db, workspaceId, accountId, id);
          if (!revokedJobs) {
            throw new HttpError(404, 'Dispositivo indisponível.');
          }
          agents.forgetDevice(id, revokedJobs);
          return redirect(res, `/devices?workspace=${workspaceId}`);
        }
      }

      if (path === '/access' || path.startsWith('/access/')) {
        if (!permits(access.role, 'members')) throw new HttpError(404, 'Página indisponível.');
        if (method === 'POST' && path === '/access/role') {
          const fields = await form(req);
          const id = fields.get('id') ?? '';
          const role = fields.get('role') as InviteRole;
          if (!roles.includes(role) || !uuid.test(id) || !await changeMember(db, workspaceId, accountId, token, id, role)) {
            throw new HttpError(404, 'Alteração indisponível.');
          }
          return redirect(res, accessLocation);
        }
        if (method === 'GET' && path === '/access') {
          return html(accessPage(access, revision, await listCollaboration(db, workspaceId, accountId)));
        }
        if (method === 'POST' && path === '/access/invites') {
          const role = (await form(req)).get('role') as InviteRole;
          if (!roles.includes(role)) throw new HttpError(400, 'Papel inválido.');
          const code = await createInvite(db, workspaceId, accountId, token, role);
          if (!code) throw new HttpError(404, 'Workspace indisponível.');
          return html(accessPage(access, revision, await listCollaboration(db, workspaceId, accountId), code), 201);
        }
        if (method === 'POST' && (path === '/access/revoke-invite' || path === '/access/revoke-member')) {
          const id = (await form(req)).get('id') ?? '';
          if (!uuid.test(id)) throw new HttpError(404, 'Recurso indisponível.');
          const target = path === '/access/revoke-invite' ? 'invite' : 'member';
          if (!await revokeAccess(db, workspaceId, accountId, token, target, id)) {
            throw new HttpError(404, 'Recurso indisponível.');
          }
          return redirect(res, accessLocation);
        }
      }

      const signedInViewer = viewer;
      async function renderWorkspace(selected: string | null, error = '', status = 200) {
        const { rows: channels } = await db.query<Channel>(
          `SELECT channel.id, channel.name,
            (SELECT m.id::text FROM message m WHERE m.channel_id = channel.id ORDER BY m.id DESC LIMIT 1) AS latest
            FROM channel
            JOIN workspace_access ON workspace_access.workspace_id = channel.workspace_id
            WHERE channel.workspace_id = $1 AND account_id = $2 ORDER BY (channel.name = 'geral') DESC, channel.name`,
          [workspaceId, accountId]
        );
        const active = selected ? channels.find(channel => channel.id === selected) : channels[0];
        if (!active) throw new HttpError(404, 'Canal indisponível.');
        const { rows: messages } = await db.query<Message>(`
          SELECT recent.id::text AS id, account.name AS author, recent.author_id, recent.body, recent.created_at
          FROM (SELECT message.* FROM message JOIN channel ON channel.id = message.channel_id
            JOIN workspace_access ON workspace_access.workspace_id = channel.workspace_id
            WHERE channel_id = $1 AND account_id = $2 ORDER BY message.id DESC LIMIT 100) AS recent
          JOIN account ON account.id = recent.author_id ORDER BY recent.id
        `, [active.id, accountId]);
        html(workspacePage(signedInViewer, access!, channels, active, messages, error, revision), status);
      }

      if (path === '/threads' || path.startsWith('/threads/')) {
        const channel = url.searchParams.get('channel') ?? '';
        const parent = url.searchParams.get('message') ?? '';
        const threadUrl = `/threads?workspace=${workspaceId}&channel=${channel}&message=${parent}`;
        if (!uuid.test(channel) || !validCursor(parent)) throw new HttpError(404, 'Thread indisponível.');
        if (method === 'GET' && path === '/threads') {
          const before = url.searchParams.get('before');
          if (before !== null && !validCursor(before)) throw new HttpError(400, 'Cursor inválido.');
          const thread = await readChannelThread(db, workspaceId, accountId, channel, parent, before);
          if (!thread) throw new HttpError(404, 'Thread indisponível.');
          return html(threadPage(access, thread, before !== null, revision));
        }
        if (method === 'POST' && path === '/threads/reply') {
          if (!permits(access.role, 'write')) throw new HttpError(403, 'Sem permissão para responder.');
          const body = ((await form(req)).get('body') ?? '').trim();
          if (!body || body.length > 2000 || body.includes('\0')) throw new HttpError(400, 'Resposta inválida.');
          if (!await sendChannelReply(db, workspaceId, accountId, token, channel, parent, body)) {
            throw new HttpError(404, 'Thread indisponível.');
          }
          return redirect(res, threadUrl + '#composer');
        }
        if (method === 'GET' && path === '/threads/events') {
          const cursor = req.headers['last-event-id'] ?? url.searchParams.get('after') ?? '0';
          if (typeof cursor !== 'string' || !validCursor(cursor)) throw new HttpError(400, 'Cursor inválido.');
          reserveMessageStream(accountId, res);
          if (!await streamChannelThread(db, res, token, workspaceId, channel, parent, cursor)) {
            throw new HttpError(404, 'Thread indisponível.');
          }
          return;
        }
      }

      if (path === '/direct' || path.startsWith('/direct/')) {
        if (!permits(access.role, 'write')) throw new HttpError(404, 'Conversa indisponível.');
        const conversation = url.searchParams.get('conversation');
        const directUrl = `/direct?workspace=${workspaceId}`;
        if (method === 'GET' && path === '/direct') {
          const before = url.searchParams.get('before');
          const filter = (url.searchParams.get('q') ?? '').trim().slice(0, 80);
          if (before !== null && (!conversation || !validCursor(before))) throw new HttpError(400, 'Cursor inválido.');
          if (filter.includes('\0')) throw new HttpError(400, 'Busca inválida.');
          const thread = conversation && uuid.test(conversation)
            ? await readDirect(db, workspaceId, accountId, conversation, before) : undefined;
          if (conversation !== null && (!selectedWorkspace || !thread)) throw new HttpError(404, 'Conversa indisponível.');
          const { contacts, conversations } = await listDirect(db, workspaceId, accountId, filter);
          return html(directPage(access, contacts, conversations, filter, revision,
            thread && conversation ? { ...thread, id: conversation, archive: before !== null } : undefined));
        }
        if (method === 'POST' && path === '/direct/start') {
          const peer = (await form(req)).get('peer') ?? '';
          const id = uuid.test(peer) && await startDirect(db, workspaceId, accountId, token, peer);
          if (!id) throw new HttpError(404, 'Conversa indisponível.');
          return redirect(res, `${directUrl}&conversation=${id}`);
        }
        if (method === 'POST' && path === '/direct/send') {
          const fields = await form(req);
          const id = fields.get('conversation') ?? '';
          const body = (fields.get('body') ?? '').trim();
          if (!body || body.length > 2000 || body.includes('\0')) throw new HttpError(400, 'Mensagem inválida.');
          if (!uuid.test(id) || !await sendDirect(db, workspaceId, accountId, token, id, body)) {
            throw new HttpError(404, 'Conversa indisponível.');
          }
          return redirect(res, `${directUrl}&conversation=${id}#composer`);
        }
        if (method === 'GET' && path === '/direct/events') {
          if (!conversation || !uuid.test(conversation)) throw new HttpError(404, 'Conversa indisponível.');
          const cursor = req.headers['last-event-id'] ?? url.searchParams.get('after') ?? '0';
          if (typeof cursor !== 'string' || !validCursor(cursor)) throw new HttpError(400, 'Cursor inválido.');
          reserveMessageStream(accountId, res);
          if (!await streamDirect(db, res, token, workspaceId, conversation, cursor)) {
            throw new HttpError(404, 'Conversa indisponível.');
          }
          return;
        }
      }

      if (method === 'GET' && path === '/events') {
        const channel = url.searchParams.get('channel') ?? '';
        const cursor = req.headers['last-event-id'] ?? url.searchParams.get('after') ?? '0';
        if (!uuid.test(channel)) throw new HttpError(404, 'Canal indisponível.');
        if (typeof cursor !== 'string' || !validCursor(cursor)) throw new HttpError(400, 'Cursor inválido.');
        reserveMessageStream(accountId, res);
        if (!await openStream(db, res, token, workspaceId, channel, cursor)) {
          throw new HttpError(404, 'Canal indisponível.');
        }
        return;
      }

      if (method === 'GET' && path === '/') return await renderWorkspace(url.searchParams.get('channel'));
      if (method === 'POST' && path === '/channels') {
        if (!permits(access.role, 'channels')) throw new HttpError(403, 'Sem permissão para criar canais.');
        const name = ((await form(req)).get('name') ?? '').trim().toLowerCase();
        if (!/^[\p{L}\p{N}][\p{L}\p{N}-]{0,39}$/u.test(name)) {
          return await renderWorkspace(null, 'Use até 40 letras, números ou hífens.', 400);
        }
        try {
          const channel = await createChannel(db, workspaceId, accountId, token, name);
          if (!channel) throw new HttpError(404, 'Workspace indisponível.');
          return redirect(res, `/?channel=${channel}${workspaceQuery}`);
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          return await renderWorkspace(null, 'Já existe um canal com esse nome.', 409);
        }
      }
      if (method === 'POST' && path === '/messages') {
        if (!permits(access.role, 'write')) throw new HttpError(403, 'Sem permissão para enviar mensagens.');
        const fields = await form(req);
        const channel = fields.get('channel') ?? '';
        const body = (fields.get('body') ?? '').trim();
        if (!uuid.test(channel)) throw new HttpError(404, 'Canal indisponível.');
        if (!body || body.length > 2000 || body.includes('\0')) {
          return await renderWorkspace(channel, 'Digite uma mensagem com até 2.000 caracteres.', 400);
        }
        if (!await sendChannelMessage(db, workspaceId, accountId, token, channel, body)) {
          throw new HttpError(404, 'Canal indisponível.');
        }
        return redirect(res, `/?channel=${channel}${workspaceQuery}#composer`);
      }
      throw new HttpError(404, 'Página não encontrada.');
    } catch (error) {
      if (res.headersSent) { res.end(); return; }
      if (error instanceof DatabaseUnavailable) {
        res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" }).end(error.message);
        return;
      }
      if (error instanceof RemoteRateError) {
        res.setHeader('Retry-After', String(error.wait));
        res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8' }).end(error.message);
        return;
      }
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) console.error('Falha interna ao processar requisição.');
      if (error instanceof HttpError && error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end(error instanceof HttpError ? error.message : 'Erro interno.');
    }
  });
  let sweeping = false;
  let nextPurge = 0;
  const cleanup = setInterval(async () => {
    if (sweeping) return;
    sweeping = true;
    try {
      await agents.sweep();
      await notices.sweep();
      if (Date.now() >= nextPurge) {
        nextPurge = Date.now() + 60_000;
        const count = await purgeChatBatch(db);
        nextPurge = Date.now() + (count === 500 ? 1000 : 86_400_000);
      }
    } catch { console.error('Falha ao expirar sessões de agente.'); }
    finally { sweeping = false; }
  }, 1000).unref();
  server.once('close', () => clearInterval(cleanup));
  if (push) {
    let delivering = false;
    const deliveries = setInterval(async () => {
      if (delivering) return;
      delivering = true;
      try { await deliverDue(db, push, pushTransport); } catch { console.error('Falha ao entregar notificações push.'); }
      finally { delivering = false; }
    }, 5000).unref();
    server.once('close', () => clearInterval(deliveries));
  }
  return server;
}
