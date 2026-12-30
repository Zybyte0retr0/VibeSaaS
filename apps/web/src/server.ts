import { scopedRead } from './row-security.ts';
import { cleanMessage } from './message-text.ts';
import { hasSecret, labelsOf, maskPersonal, scanText } from './secret-scan.ts';
import { cancelDeletion, exportChunks, type ExportOptions, Limiter, requestDeletion } from './account-data.ts';
import { errorPage } from './error-views.ts';
import { readiness } from './health.ts';
import { httpLimits } from './http-limits.ts';
import { accountBanners, deviceLinks, dangerSection, dateText, securitySection, stepUpControl, type SecurityFlash } from './account-views.ts';
import { SecretKeyError, SecretUnavailable } from './secret-box.ts';
import { challengeCookieName, challengeLive, challengeMaxAge, completeChallenge, listTrustedDevices, loginCookie, readCookie, removeTrustedDevices, startChallenge, trustedCookieName, trustedMaxAge, twoFactorActive, useTrustedDevice } from './login.ts';
import { changePassword, checkPassword, confirmTwoFactor, regenerateRecovery, disableTwoFactor, maxPasswordLength, minPasswordLength, isRecoveryShape, requireFactor, requireStrongFactor, startTwoFactor, twoFactorState } from './two-factor.ts';
import { lockSession, PhoneSessionError, refusePhone } from './access-lock.ts';
import {
  completeWithPasskey, hasPasskey, listPasskeys, loginOptions, loginWithPasskey, passkeySupport, pendingHasPasskey, registerPasskey, registrationOptions,
  removePasskey, secondOptions, stepUpOptions, stepUpVerify, type AssertionPayload
} from './passkeys.ts';
import { checkHeadFile, verifyForOfficer } from './audit-chain.ts';
import { ipPrefix } from './audit.ts';
import { deviceDenial, getAiPolicy, listIntegrations, parseModels, setAiPolicy, setDevicePermission, isProvider } from './integrations.ts';
import { integrationsPage } from './integration-views.ts';
import { clearMisses, loginGate, loginKey, loginMissLimit, recordMiss } from './login-limit.ts';
import { graceSeconds, handleReuse, rotateSession } from './session-rotation.ts';
import { listAlerts, markSeen, noteLogin, notMe, tryAlert, type AlertKind } from './security-alerts.ts';
import { securityAlertsPage } from './security-alert-views.ts';
import { isStepUpPurpose } from './stepup.ts';
import { ReauthError } from './reauth.ts';
import { emergencyRevoke, expectedPhrase } from './emergency.ts';
import { emergencyPage, verifyPage } from './emergency-views.ts';
import { startRetention } from './retention.ts';
import { minAge, needsAgeDeclaration, recordAgeDeclaration } from './age.ts';
import { recordAudit, runWithRequest, type AuditEntry, queryTrail } from './audit.ts';
import { auditPage } from './audit-views.ts';
import {
  addNote, assessRisk, classifyIncident, closeIncident, decideNotice, exportIncident, getIncident, incidentCounts, listIncidents, markCommunicated,
  openIncident, setContainment, setImpact
} from './incidents.ts';
import { incidentListPage, incidentPage, platformScope, type ViewScope } from './incident-views.ts';
import { acknowledgeNotice, flagWorkspaces, listFlagged, listWorkspaceNotices, noticeSummary } from './incident-notices.ts';
import { randomUUID } from 'node:crypto';
import { clientAddress, type TrustedProxies } from './client-ip.ts';
import { hostGuard, isLoopback } from './host-guard.ts';
import { isTheme, saveTheme, themes, type Theme } from './themes.ts';
import {
  CommunityError, createCommunity, createRoom, decideReport, getCommunity, history, historyPage, replyPage, joinCommunity, leaveCommunity, listBlocks,
  createReply, editReply, listCommunityPins, setCommunityPin, listCommunities, listMembers, listReplies, listRooms, moderate, removeReply, replyCounts, threadRoot, moderationActions, moderationQueue, myReports, readable, removeMessage,
  reportCommunity, reportDecisions, sendCommunityMessage, setBlock, setVisibility, toggleCommunityReaction, type ModerationAction, type ReportDecision
} from './communities.ts';
import {
  PostError, addComment, createPost, decideReport as decidePostReport, editComment, editPost, reportComment, masksSomething, setReaction, visibleImage, getPost, isModerator, listFollowing, listPosts, moderationQueue as postQueue,
  parseTab, removeComment, removePost, reportDecisions as postDecisions, reportPost, setFollow, setLike, setSave, suspensionOf
} from './posts.ts';
import { feedLive } from './feed-live.ts';
import { InvalidImage, maxImageBytes, readImage, sanitizeImage } from './feed-images.ts';
import { maxGifBytes, photoTooLarge, preparePhoto, removePhoto, renderAvatars, savePhoto, sendPhoto } from './photos.ts';
import { getDevProfile, listAuthorPosts, saveDevProfile } from './devprofile.ts';
import { appealDecisions, appealNotice, appealQueue, decideAppeal, listNotices } from './profile-appeals.ts';
import { decideProfileReport, profileDecisions, profileQueue, reportProfile } from './profile-reports.ts';
import { cleanTerm, parseCursor, searchMessages, SearchTimeout, type SearchScope } from './message-search.ts';
import { searchPage } from './message-search-views.ts';
import { changeMessage } from './message-edit.ts';
import { attachReactions, toggleReaction } from './reactions.ts';
import { listChannelPins, setChannelPin, type Pin } from './pins.ts';
import { isReactionCode } from './reaction-codes.ts';
import { devProfilePage, editDevProfilePage } from './devprofile-views.ts';
import { feedPage as postsPage, peoplePage, postModerationPage, postPage } from './post-views.ts';
import {
  SkillError, addVersion, createSkill, decideSkillReport, diffVersions, getSkill, getVersion, listCatalog, manifestOf, removeSkill,
  reportSkill, setVisibility as setSkillVisibility, skillReports
} from './skills.ts';
import { catalogPage as skillCatalogPage, diffPage, newSkillPage, skillModerationPage, skillPage, versionPage, draftOf, type SkillDraft } from './skill-views.ts';
import { communityEvents } from './community-live.ts';
import { blocksPage, catalogPage, joinPage, membersPage, moderationPage, roomPage, communityThreadPage } from './community-views.ts';
import { workspaceEvents, currentStream } from './workspace-events.ts';
import { insertWorkspace, maxOwnedWorkspaces, selectWorkspace, WorkspaceLimit } from './workspaces.ts';
import { findProfile, editProfile, insertAccount, normalizeUsername, PublicCodeExhausted, reservedUsername, validNickname, type Profile } from './identity.ts';
import { profilePage, settingsPage, workspacesPage, unreadBadge, unreadMarker } from './views.ts';
import {
  PrivacyError, acceptLegal, consentHistory, decideRequest, deviceLabel, escalateRequest, getMine, isOfficer, isPurpose, legalBody, legalDocuments,
  listMine, listSessions, officerCounts, openPublicRequest, openRequest, overview as privacyOverview, preferences as privacyPreferences, queue as privacyQueue,
  queueItem, revokeSession, setPreference, declineFeedPeople, feedPeopleUndecided, setProcessingBlock, touchSession, trackPublic, withdrawRequest, workspaceItem, workspaceRequests
} from './privacy.ts';
import { FactorRequired, factorKinds, requireActiveFactor } from './privileged.ts';
import { factorRequiredPage, legalDocumentPage, privacyCenterPage, publicPrivacyPage, queueItemPage, queuePage, requestPage, trackPage } from './privacy-views.ts';
import { loadDashboard, touchVisit } from './dashboard.ts';
import { dashboardPage } from './dashboard-views.ts';
import { olderPageSize, olderParam } from './older.ts';
import { heldRead, isHomePage, markAllRead, markRead, markUnread, setHomePage, type HomePage } from './read-state.ts';
import { decideLink, issueCode, listPhones, ownComputers, ownLinks, pendingFor, phoneCookieMaxAge, phoneCookieName, phoneScope, redeemCode, revokePhone,
  type PhoneScope } from './device-link.ts';
import { linkPage, phonesPage, type PhonesView } from './device-link-views.ts';
import { AgentNotices } from './agent-notices.ts';
import { notificationsPage } from './notification-views.ts';
import { feedPreferences, listNotifications, markNoticesRead, saveFeedPreferences, unreadCount } from './feed-notices.ts';
import { listBlocked, listConnections, searchPeople, searchPosts, setFeedBlock } from './feed-people.ts';
import { blockedPage, connectionsPage, noticesPage, feedSearchPage } from './feed-people-views.ts';
import { WebPush, type PushOptions } from './web-push.ts';
import { checkStatus, clearStatus, directPeer, setStatus, statusOfUsername, visibleStatuses } from './status.ts';
import { statusForm, statusLine } from './status-views.ts';
import { isMuteDuration, setMute } from './mutes.ts';
import { pageMarks } from './marks.ts';
import { muteLabel } from './mute-views.ts';
import { gotoItems } from './goto.ts';
import { attachSaved, changeSaved, listSaved, setSaved } from './saved.ts';
import { savedHref, savedPage } from './saved-views.ts';
import { hasHidden } from './text-safety.ts';
import { agentPage, aiNav, type ChatEntry } from './agent-views.ts';
import { chatMessages, listChats, setRetention } from './agent-chats.ts';
import { DatabaseUnavailable } from './database.ts';
import { validFeedCursor, createFeedSource, exportFeedFavorites, importFeed, InvalidFeed, listFeed, parseAtom, parseRss, removeFeedSource, setFeedFavorite } from './feed.ts';
import { readCursor } from './page-cursor.ts';
import { cancelRemoteSession, createRemoteSession, isRemoteAction, listRemoteSessions, remoteDeviceSession, transitionRemoteSession } from './remote-sessions.ts';
import { streamRemoteSession } from './remote-stream.ts';
import { cancelBridgeRequest, decideBridgeRequest, listBridgeRequests, nextBridgeRequest, requestBridgeStatus } from './bridge-requests.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { directPeerRemoved, listDirect, readDirect, sendDirect, startDirect, streamDirect } from './direct.ts';
import { directPage, threadPage } from './views.ts';
import { readChannelThread, sendChannelReply, streamChannelThread } from './threads.ts';
import { createChannel, sendChannelMessage } from './messages.ts';
import { createPasswordSession, getViewer, listAccess, hashPassword, hashToken, rotateSeconds, verifyPassword, permits, roles, type AuthMethod, type InviteRole } from './auth.ts';
import { needsRehash, PasswordBusy, upgradePassword } from './password.ts';
import type { Database, Queryable } from './database.ts';
import { AgentSessions, renewMs, streamAgentSession, validLocalModel } from './agent-sessions.ts';
import { getBridgeIdentity, hasOpenPairing, heartbeat, listDevices, newPairing, pairDevice, revokeDevices, revokeReusedToken, rotateDeviceToken, touchDevice } from './bridge.ts';
import { openStream, validCursor } from './live.ts';
import { streamMux, virtualRequests, virtualResponses } from './stream-mux.ts';
import { createGate, liveHub } from './live-hub.ts';
import { callRoutes } from './call-routes.ts';
import { callsFor, parseIceServers } from './calls.ts';
import { canType, canTypeInCommunity, canTypeInThread, setPresenceHidden } from './presence.ts';
import { applySecurityHeaders, sessionCookieName } from './security-headers.ts';
import { sendStatic } from './static-files.ts';
import { rates, ResourceLimit, streamCaps } from './limits.ts';
import { slowDownPage } from './limit-views.ts';
import { ipKey, Rate } from './rate-limit.ts';
import { cancelRecovery, confirmRecoveryKey, createRecoveryKey, displayKey, isKeyShape, issueFirstKey, normalizeKey, recoverAccount, recoveryState } from './recovery.ts';
import { recoverPage, recoveryKeyPage, recoverySection, type RecoveryFlash } from './recovery-views.ts';
import { acceptInvite, changeMember, createInvite, listCollaboration, maxGuestDays, revokeAccess, setGuestExpiry, validGuestDays } from "./collaboration.ts";
import { ExportDenied, getPolicy, panelCounts, panelReport, setPolicy, workspaceExportChunks, workspaceTrail } from './workspace-policy.ts';
import { twoFactorBlockedPage, workspacePrivacyPage, type Flash } from './workspace-policy-views.ts';
import { agePage, accessPage, authPage as authPageBase, loginCodePage as loginCodePageBase, devicesPage, feedPage, remotePage, workspacePage, type Channel, type Message } from './views.ts';

const publicDirectory = new URL(
  import.meta.url.endsWith('.ts') ? '../public/' : '../../../../apps/web/public/',
  import.meta.url
);
const assets = new Map([
  ['/goto.js', ['goto.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
  ['/system-theme.js', ['system-theme.js', 'text/javascript']],
  ['/appearance.js', ['appearance.js', 'text/javascript']],
  ['/settings-device.js', ['settings-device.js', 'text/javascript']],
  ['/pwa-client.js', ['pwa-client.js', 'text/javascript']],
  ['/pwa-offline.js', ['pwa-offline.js', 'text/javascript']],
  ['/pwa/offline.html', ['pwa/offline.html', 'text/html']],
  ['/pwa/offline.css', ['pwa/offline.css', 'text/css']],
  ['/pwa/icon-180.png', ['pwa/icon-180.png', 'image/png']],
  ['/pwa/icon-192.png', ['pwa/icon-192.png', 'image/png']],
  ['/pwa/icon-512.png', ['pwa/icon-512.png', 'image/png']],
  ['/panels.js', ['panels.js', 'text/javascript']],
  ['/avatar.js', ['avatar.js', 'text/javascript']],
  ['/live.js', ['live.js', 'text/javascript']],
  ['/call.js', ['call.js', 'text/javascript']],
  ['/call-voice.js', ['call-voice.js', 'text/javascript']],
  ['/call-status.js', ['call-status.js', 'text/javascript']],
  ['/posts-live.js', ['posts-live.js', 'text/javascript']],
  ['/mux.js', ['mux.js', 'text/javascript']],
  ['/limits.js', ['limits.js', 'text/javascript']],
  ['/link.js', ['link.js', 'text/javascript']],
  ['/agent.js', ['agent.js', 'text/javascript']],
  ['/remote.js', ['remote.js', 'text/javascript']],
  ['/community.js', ['community.js', 'text/javascript']],
  ['/community-thread.js', ['community-thread.js', 'text/javascript']],
  ['/community-reactions.js', ['community-reactions.js', 'text/javascript']],
  ['/passkey.js', ['passkey.js', 'text/javascript']],
  ['/desktop-link.js', ['desktop-link.js', 'text/javascript']],
  ['/desktop-backup.js', ['desktop-backup.js', 'text/javascript']]
]);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

class HttpError extends Error {
  status: number;
  retryAfter?: number;
  constructor(status: number, message: string, retryAfter?: number) { super(message); this.status = status; this.retryAfter = retryAfter; }
}

/** Como a tela da revogação emergencial pede o segundo fator: código do aplicativo e/ou passkey (só se este endereço aceita passkeys). */
async function emergencyFactors(db: Queryable, account: string, support: { available: boolean }) {
  const kinds = await factorKinds(db, account);
  return { totp: kinds.totp, passkey: kinds.passkey && support.available };
}

function redirect(res: ServerResponse, location: string) {
  res.writeHead(303, { Location: location }).end();
}

const plainCookie = /(?:^|;\s*)tb_session=([\w-]{43})(?:;|$)/;
const hostCookie = /(?:^|;\s*)__Host-tb_session=([\w-]{43})(?:;|$)/;

function sessionCookie(value: string, maxAge: number, secure: boolean) {
  return `${sessionCookieName(secure)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

async function form(req: IncomingMessage, limit = 32_768) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
    throw new HttpError(415, 'Formato de formulário inválido.');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Formulário muito grande.');
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

// Recusa na hora um corpo grande demais. O resto que o navegador ainda estiver mandando é jogado fora (sem isso ele pode não ler a
// resposta), com teto de bytes e de tempo; passou, a conexão é derrubada.
function discardBody(req: IncomingMessage, allowance: number, tooLarge: string) {
  setImmediate(() => {
    if (req.destroyed || req.complete) return;
    const timer = setTimeout(() => req.destroy(), 10_000).unref();
    let extra = 0;
    req.on('data', (chunk: Buffer) => { extra += chunk.length; if (extra > allowance) req.destroy(); });
    req.once('close', () => clearTimeout(timer)).once('end', () => clearTimeout(timer));
    req.resume();
  });
  return new HttpError(413, tooLarge);
}

// Publicação com print: multipart lido pelo próprio Node (sem dependência). Acima do limite nada fica na memória.
async function uploadForm(req: IncomingMessage, limit = maxImageBytes + 200_000, tooLarge = 'A imagem deve ter até 5 MB.') {
  const chunks: Buffer[] = [];
  if (Number(req.headers['content-length']) > limit) throw discardBody(req, limit * 2, tooLarge);
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw discardBody(req, limit * 2, tooLarge);
    chunks.push(chunk);
  }
  return new Response(Buffer.concat(chunks), { headers: { 'Content-Type': req.headers['content-type']! } }).formData()
    .catch(() => { throw new HttpError(400, 'Formulário inválido.'); });
}

// Importação das Fontes: XML colado (urlencoded) ou arquivo .xml (multipart), com o mesmo teto de 32 KB e o mesmo validador.
const maxFeedXml = 32_768;
async function feedImportForm(req: IncomingMessage) {
  const tooLarge = 'O XML deve ter até 32 KB.';
  if (req.headers['content-type']?.split(';')[0] !== 'multipart/form-data') {
    const fields = await form(req, maxFeedXml);
    return { source: fields.get('source') || null, format: fields.get('format'), xml: fields.get('rss') ?? '' };
  }
  const fields = await uploadForm(req, maxFeedXml * 2 + 2048, tooLarge);
  const text = (name: string) => { const value = fields.get(name); return typeof value === 'string' ? value : ''; };
  const file = fields.get('file') as File | string | null;
  let xml = text('rss');
  if (file && typeof file !== 'string' && file.size) {
    if (file.size > maxFeedXml) throw new HttpError(413, tooLarge);
    try { xml = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); }
    catch { throw new InvalidFeed('O arquivo precisa estar em UTF-8.'); }
  } else if (Buffer.byteLength(xml) > maxFeedXml) throw new HttpError(413, tooLarge);
  if (!xml.trim()) throw new InvalidFeed('Escolha um arquivo .xml ou cole o XML do feed.');
  return { source: text('source') || null, format: text('format'), xml };
}

// Formulário de skills: corpo maior só nesta rota e UTF-8 estrito (byte inválido é recusado, nunca trocado).
async function strictForm(req: IncomingMessage, limit: number) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
    throw new HttpError(415, 'Formato de formulário inválido.');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Formulário muito grande.');
    chunks.push(chunk);
  }
  const fields = new URLSearchParams();
  try {
    const decode = (value: string) => decodeURIComponent(value.replace(/\+/g, ' '));
    for (const pair of new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)).split('&')) {
      if (!pair) continue;
      const cut = pair.indexOf('=');
      fields.append(decode(cut < 0 ? pair : pair.slice(0, cut)), cut < 0 ? '' : decode(pair.slice(cut + 1)));
    }
  } catch { throw new HttpError(400, 'O texto precisa ser UTF-8 válido.'); }
  return fields;
}

function jsonReply(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
}

// Corpo das rotas de passkey: formulário com UM campo, "payload", que carrega um objeto JSON de strings (campos base64url do WebAuthn).
async function passkeyPayload(req: IncomingMessage): Promise<Record<string, unknown>> {
  const fields = await form(req, 65_536);
  try {
    const data: unknown = JSON.parse(fields.get('payload') ?? '');
    if (data && typeof data === 'object' && !Array.isArray(data)) return data as Record<string, unknown>;
  } catch { /* cai no erro abaixo */ }
  throw new HttpError(400, 'Dados da passkey inválidos.');
}

function isUniqueViolation(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

// A logo da Cezbyte só é servida e mostrada se o arquivo existir quando o servidor inicia.
const brandDirectory = new URL('brand/', publicDirectory);
const linkExpired = 'O pedido para ligar este celular venceu sem ser permitido. Entre de novo.';

export function createTalkByteServer(db: Database, publicOrigin?: string, desktopKey?: string, brand = brandDirectory, trustedProxies?: TrustedProxies, pushOptions?: PushOptions, adapters?: readonly string[], allowedHosts?: ReadonlySet<string>) {
  const acceptsHost = hostGuard(publicOrigin, allowedHosts);
  // Endereço de escuta (só existe depois do listen): decide se IPs da rede valem como nome do servidor e se cabe o aviso de texto sem cifra.
  let bound = () => undefined as string | undefined;
  const logoFile = new URL('cezbyte.png', brand);
  const logo = existsSync(logoFile);
  const agents = new AgentSessions(db, undefined, adapters);
  const push = new WebPush(db, pushOptions);
  const notices = new AgentNotices(db, (owner, device) => void push.dispatch(owner, device).catch(() => console.error('Falha ao enviar notificação push.')));
  const noticeStreams = new Map<string, number>();
  // Identificador opaco da conta para o navegador separar o consentimento entre contas.
  const noticeAccount = (id: string) => hashToken('notices:' + id).slice(0, 24);
  // Chats de IA do dono com o estado de agora: o que o Bridge anuncia, o que está em execução e o último aviso de limite.
  // Aparelho ligado: só os chats dos computadores aprovados.
  async function aiChats(account: string, workspace: string, phone?: PhoneScope): Promise<ChatEntry[]> {
    const announced = (await listDevices(db, workspace, account)).filter(device => !device.revoked_at)
      .flatMap(device => agents.announced(device.id).map(item => ({ device: device.id, ...item })));
    const limited = await notices.limited(account);
    return (await listChats(db, account, workspace, announced)).filter(chat => !phone || phone.devices.includes(chat.device_id)).map(chat => ({ ...chat, state:
      chat.revoked ? 'revoked' as const
        : !announced.some(item => item.device === chat.device_id && item.model === chat.model && item.adapter === chat.adapter) ? 'offline' as const
          : limited.has(JSON.stringify([chat.device_id, chat.adapter, chat.model])) ? 'limited' as const : chat.busy ? 'busy' as const : 'online' as const }));
  }
  const bindStream = workspaceEvents(db);
  const calls = callsFor(db);
  // O app de computador não aceita ajustes de rede pelo ambiente (desktop.ts).
  const call = callRoutes(calls, parseIceServers(desktopKey ? undefined : process.env.TALKBYTE_ICE_SERVERS));
  const communityStream = communityEvents(db);
  const streams = new Map<string, number>();
  function reserveMessageStream(account: string, res: ServerResponse) {
    if (virtualResponses.has(res)) return;
    const current = streams.get(account) ?? 0;
    if (current >= 4) throw new HttpError(429, 'Limite de conexões atingido.');
    streams.set(account, current + 1);
    res.once('close', () => {
      const remaining = (streams.get(account) ?? 1) - 1;
      if (remaining) streams.set(account, remaining);
      else streams.delete(account);
    });
  }
  const clientIp = (req: IncomingMessage) => clientAddress(req.socket.remoteAddress, req.headers['x-forwarded-for'], trustedProxies);
  // Trilha de auditoria (audit.ts): só ator, ação, alvo e resultado. O id de correlação e o prefixo do IP vêm do contexto da requisição.
  const log = (entry: AuditEntry) => recordAudit(db, entry);
  // Taxas (valores em limits.ts). Antes do login a chave é o endereço; depois, a conta.
  const limitKey = (req: IncomingMessage) => ipKey(clientIp(req));
  const rate = Object.fromEntries(Object.entries(rates).map(([name, windows]) => [name, new Rate(windows)])) as Record<keyof typeof rates, Rate>;
  // Baldes separados por finalidade: um formulário nunca gasta a cota do outro.
  const pairFailures = new Rate(rates.secretFailure), trackFailures = new Rate(rates.secretFailure), deviceFailures = new Rate(rates.secretFailure);
  const accountForms = new Map(['privacy', 'profile', 'devprofile', 'profilereport', 'profileappeal', 'feedblock', 'status'].map(name => [name, new Rate(rates.accountForm)]));
  const later = 'Aguarde um minuto e tente novamente.';
  function limit(bucket: Rate, key: string, message = later) {
    const wait = bucket.wait(key);
    if (wait) throw new HttpError(429, message, wait);
  }
  // Token já trocado, reapresentado fora da janela: revoga o dispositivo antes de recusar (bridge.ts).
  async function bridgeRefused(req: IncomingMessage, credential: string | undefined) {
    const reused = credential ? await revokeReusedToken(db, credential) : undefined;
    if (reused) {
      agents.forgetDevice(reused.device, reused.jobs);
      await log({ action: 'device.reuse_detected', actor: reused.owner, targetKind: 'device', targetRef: reused.device, result: 'denied' });
    }
    return deviceRefused(req);
  }
  const limitForm = (name: string, account: string) => limit(accountForms.get(name)!, account);
  // Segredo recusado: conta a falha; passou do teto, responde 429. Quem apresenta o segredo certo nunca chega aqui.
  function refused(bucket: Rate, req: IncomingMessage, status: number, message: string) {
    const wait = bucket.wait(limitKey(req));
    return wait ? new HttpError(429, later, wait) : new HttpError(status, message);
  }
  const deviceRefused = (req: IncomingMessage) => refused(deviceFailures, req, 401, 'Dispositivo indisponível.');

  const exportLimit = new Limiter(3, 3_600_000);
  const feedEvents = feedLive(db);
  const uploadLimit = new Limiter(20, 600_000);
  const photoLimit = new Limiter(10, 600_000);
  // Código de vínculo: limites por conta, além das tentativas contadas no banco (device-link.ts).
  const linkIssueLimit = new Limiter(10, 600_000);
  const linkRedeemLimit = new Limiter(10, 300_000);
  const stepUpLimit = new Limiter(20, 60_000);
  const workspaceExportLimit = new Limiter(3, 3_600_000);
  const publicPrivacyLimit = new Limiter(5, 3_600_000);
  // Busca de mensagens: 30 por minuto por conta (processo único, como os demais limites em memória).
  const searchLimit = new Limiter(30, 60_000);
  const gotoLimit = new Limiter(60, 60_000);
  const feedSearchLimit = new Limiter(30, 60_000);
  const reactLimit = new Limiter(60, 60_000);
  // Verificação da cadeia da trilha: relê a tabela inteira, então 4 por minuto por responsável.
  const verifyLimit = new Limiter(4, 60_000);
  const ready = readiness(() => db.query('SELECT 1'));
  // Cada requisição ganha um id de correlação (também no cabeçalho X-Request-Id) e o contexto que a trilha de auditoria usa.
  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const correlation = randomUUID();
    res.setHeader('X-Request-Id', correlation);
    return runWithRequest(correlation, clientIp(req), () => handleRequest(req, res));
  };
  const mux = streamMux((req, res) => handle(req, res));
  const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
    applySecurityHeaders(res);
    if (desktopKey && (req.headers['x-talkbyte-desktop'] !== desktopKey ||
        req.headers.host !== `127.0.0.1:${req.socket.localPort}`)) {
      res.writeHead(403).end();
      return;
    }
    // Antes de autenticar: um único Host, e um nome que este servidor conhece. A resposta não repete o que veio.
    if ((req.rawHeaders?.filter((value, index) => index % 2 === 0 && value.toLowerCase() === 'host').length ?? 1) !== 1 ||
        !acceptsHost(req.headers.host ?? '', bound(), req.socket.remoteAddress)) {
      res.writeHead(421, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Endereço não reconhecido por este servidor TalkByte.');
      return;
    }
    let errorTheme: Theme = 'classic';
    try {
      // Forma canônica (minúsculas, sem a porta padrão), a mesma que o navegador manda em Origin.
      const origin = publicOrigin ?? new URL(`http://${req.headers.host}`).origin;
      const url = new URL(req.url ?? '/', origin);
      const path = url.pathname;
      const method = req.method;
      const secure = origin.startsWith('https://');
      // Passkeys: o rpId é o nome do host da origem; o app desktop (127.0.0.1) e endereços IP ficam sem a opção (passkeys.ts).
      const passkey = passkeySupport(origin, Boolean(desktopKey));
      const authPage = (mode: 'login' | 'register', error = '') => authPageBase(mode, error, { available: passkey.available, reason: passkey.available ? undefined : passkey.reason });
      const loginCodePage = (recovery: boolean, error = '', offerPasskey = false) => loginCodePageBase(recovery, error,
        offerPasskey ? { available: passkey.available, reason: passkey.available ? undefined : passkey.reason } : undefined);
      // Só com origem pública https: em http o cabeçalho seria ignorado e, em loopback, indevido.
      if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
      const bridgeApi = [
        '/api/bridge/v1/pair', '/api/bridge/v1/heartbeat', '/api/bridge/v1/rotate',
        '/api/bridge/v1/requests/next', '/api/bridge/v1/requests/decide',
        '/api/bridge/v1/sessions/next', '/api/bridge/v1/sessions/transition'
      ].includes(path);
      const agentApi = ['/api/bridge/v1/agent/limit', '/api/bridge/v1/agent/next', '/api/bridge/v1/agent/state', '/api/bridge/v1/agent/event',
        '/api/bridge/v1/agent/grant', '/api/bridge/v1/agent/dispatch'].includes(path);
      if (method === 'POST' && !bridgeApi && !agentApi && req.headers.origin !== origin) {
        throw new HttpError(403, 'Origem do formulário inválida.');
      }
      const asset = assets.get(path);
      if (method === 'GET' && asset) {
        const [file, contentType] = asset;
        // O manifesto muda com o tema escolhido: continua sob demanda e sem cache (Cache-Control: no-store global).
        if (path !== '/manifest.webmanifest') {
          await sendStatic(req, res, new URL(file, publicDirectory), contentType);
          return;
        }
        const body = await readFile(new URL(file, publicDirectory));
        const choice = url.searchParams.get('theme');
        const canvas = themes[isTheme(choice) ? choice : 'classic'].canvas;
        res.writeHead(200, { 'Content-Type': contentType }).end(JSON.stringify({
          ...JSON.parse(body.toString()), theme_color: canvas, background_color: canvas
        }));
        return;
      }
      if (method === 'GET' && logo && path === '/brand/cezbyte.png') {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' }).end(await readFile(logoFile));
        return;
      }
      // /health/live: o processo atende. /health/ready: o banco responde. /health segue como sempre (prontidão, para quem já usa).
      if (method === 'GET' && (path === '/health' || path === '/health/live' || path === '/health/ready')) {
        if (path === '/health') await ready();
        if (path === '/health/ready' && !await ready().then(() => true, () => false)) {
          jsonReply(res, 503, { status: 'unavailable' });
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"ok"}');
        return;
      }

      if (method === 'POST' && agentApi) {
        const fields = await form(req);
        const credential = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1];
        const device = credential && await getBridgeIdentity(db, credential);
        if (!device) throw await bridgeRefused(req, credential);
        if (device.stale) await touchDevice(db, device.id);
        if (path.endsWith('/limit')) {
          if (!await notices.report(device.id, fields)) throw new HttpError(400, 'Observação de limite recusada.');
          res.writeHead(204).end();
          return;
        }
        if (path.endsWith('/next')) {
          const model = fields.get('model') ?? '';
          const adapter = fields.get('adapter') ?? 'ollama';
          if (!validLocalModel(model)) throw new HttpError(400, 'Modelo inválido.');
          if (!agents.accepts(adapter)) throw new HttpError(400, 'Adaptador inválido.');
          if (!agents.advertise(device.id, model, device.owner_id, adapter)) throw new HttpError(429, 'Limite de dispositivos atingido.');
          const job = await agents.next(device.id, model, adapter);
          if (!job) res.writeHead(204).end();
          else res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(job));
          return;
        }
        const id = fields.get('id') ?? '';
        const state = uuid.test(id) && await agents.state(id, device.id);
        if (!state) throw new HttpError(404, 'Sessão indisponível.');
        if (path.endsWith('/grant') || path.endsWith('/dispatch')) {
          const operation = fields.get('operation') ?? '';
          const model = fields.get('model') ?? '';
          const adapter = fields.get('adapter') ?? 'ollama';
          if (operation !== 'agent.text.generate' || !validLocalModel(model) || !agents.accepts(adapter)) throw new HttpError(400, 'Escopo inválido.');
          if (path.endsWith('/grant')) {
            const grant = await agents.issueDispatchGrant(id, device.id, operation, model, adapter);
            if (!grant) throw new HttpError(409, 'Concessão recusada.');
            res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(grant));
          } else {
            const token = fields.get('token') ?? '';
            if (!/^[\w-]{43}$/.test(token) || !await agents.consumeDispatchGrant(id, device.id, operation, model, token, adapter)) {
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
          if (!await agents.apply(id, device.id, action, sequence, fields.get('text') ?? '')) {
            throw new HttpError(409, 'Evento recusado.');
          }
          res.writeHead(204).end();
        }
        return;
      }

      if (method === 'POST' && bridgeApi) {
        if (path.endsWith('/pair')) {
          const fields = await form(req);
          const code = fields.get('code') ?? '';
          const name = (fields.get('name') ?? '').trim();
          if (!name || name.length > 60 || hasHidden(name) || !/^[\w-]{43}$/.test(code)) {
            throw refused(pairFailures, req, 400, 'Pareamento inválido.');
          }
          const device = await pairDevice(db, code, name);
          if (device === 'limit') throw new HttpError(429, 'Limite de dispositivos do workspace atingido.');
          if (!device) throw refused(pairFailures, req, 404, 'Pareamento indisponível.');
          res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify(device));
          return;
        }
        const credential = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1];
        if (!credential || !await heartbeat(db, credential)) throw await bridgeRefused(req, credential);
        if (path === '/api/bridge/v1/rotate') {
          const next = (await form(req)).get('next') ?? undefined;
          if (next !== undefined && !/^[\w-]{43}$/.test(next)) throw new HttpError(400, 'Credencial inválida.');
          const rotation = await rotateDeviceToken(db, credential, next);
          if (!rotation) throw deviceRefused(req);
          if (rotation === 'stale') throw new HttpError(409, 'Troca de credencial recusada.');
          if (next !== undefined && rotation.applied) {
            const identity = await getBridgeIdentity(db, next);
            await log({ action: 'device.rotate', actor: identity?.owner_id, targetKind: 'device', targetRef: identity?.id });
          }
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(rotation));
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
          if (!entry) throw deviceRefused(req);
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
          const approved = await decideBridgeRequest(db, credential, id, decision);
          await log({ action: 'device.approval', actor: (await getBridgeIdentity(db, credential))?.owner_id, targetKind: 'bridge_request', targetRef: id,
            result: approved ? 'ok' : 'denied' });
          if (!approved) {
            throw new HttpError(404, 'Solicitação indisponível.');
          }
        }
        res.writeHead(204).end();
        return;
      }

      // Em https só vale o cookie __Host-: um tb_session sem prefixo (injetado por subdomínio) é ignorado.
      let token = req.headers.cookie?.match(secure ? hostCookie : plainCookie)?.[1] ?? '';
      const viewer = await getViewer(db, token, rotateSeconds());
      errorTheme = viewer?.theme ?? errorTheme;
      // Rotação do token (session-rotation.ts): em GET, quando o token passou da idade, troca por um novo e manda o cookie. O antigo vale só pela
      // janela de tolerância; reaparecer depois dela, com a família ainda viva, encerra a família (reutilização) e o cookie é limpo.
      // Canal virtual do fluxo único: a rotação é do pedido físico, o único que entrega o cookie.
      const virtual = virtualRequests.has(req);
      if (viewer?.rotateDue && !virtual && (method === 'GET' || method === 'HEAD')) {
        const next = await rotateSession(db, viewer.id, token, { rotateAfter: rotateSeconds(), grace: graceSeconds() }).catch(() => undefined);
        if (next) { token = next; res.setHeader('Set-Cookie', sessionCookie(next, 86_400, secure)); }
      } else if (!viewer && token && !virtual) {
        const reused = await handleReuse(db, token).catch(() => undefined);
        if (reused) res.setHeader('Set-Cookie', sessionCookie('', 0, secure));
      }
      // Depois de ação sensível (senha, 2FA) o token também é trocado, na mesma resposta, sem esperar a idade.
      const rotateNow = async () => {
        if (!viewer) return;
        const next = await rotateSession(db, viewer.id, token, { force: true, grace: graceSeconds() }).catch(() => undefined);
        if (next) { token = next; res.setHeader('Set-Cookie', sessionCookie(next, 86_400, secure)); }
      };
      // Alertas de segurança da conta (security-alerts.ts): falham em silêncio, como a trilha.
      const alertTo = (account: string, kind: AlertKind, detail: string | null = null) => tryAlert(db, account, kind, detail);
      const noteDevice = async (account: string) => {
        try { await noteLogin(db, account, deviceLabel(req.headers['user-agent']), ipPrefix(clientIp(req))); } catch { console.error('Falha ao registrar o aparelho do login.'); }
      };
      if (viewer && !virtual) await touchSession(db, hashToken(token), deviceLabel(req.headers['user-agent']));
      if (method === 'GET' && path === '/mux/events') {
        // O cookie dos canais leva o token atual, já girado por este pedido.
        const sent = req.headers.cookie?.match(secure ? hostCookie : plainCookie)?.[1];
        await mux(req, res, url, viewer?.id, value => sent ? value.replaceAll(sent, token) : value);
        return;
      }
      const html = (render: ReturnType<typeof authPage>, status = 200) => {
        let content = render(viewer?.theme ?? 'classic');
        // Avisos da conta (exclusão agendada, 2FA recém-ativada) no topo de toda página de sessão.
        const banners = accountBanners(viewer?.notice);
        if (banners) content = content.replace('<p class="network-status" data-connection-status role="status"></p>', marker => marker + banners);
        // "Ir para…" só existe com sessão. Na janela da ligação não: sair da página derrubaria a chamada.
        if (viewer && !content.includes(' data-call-room ')) content = content.replace('</body>', () => '<script src="/goto.js" defer></script></body>');
        const write = (body: string) => void res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }).end(body);
        // Fotos de perfil: uma consulta por página, com a mesma regra de acesso da imagem. Falhou, fica a inicial.
        const send = (body: string): void | Promise<void> => viewer && body.includes('data-avatar="')
          ? renderAvatars(db, viewer, body, path === '/posts' || path.startsWith('/posts/')).then(write, () => write(body)) : write(body);
        // Contador de avisos do Feed: uma contagem curta por índice, só nas páginas que têm o lugar dele.
        if (!viewer || !content.includes(unreadMarker)) return send(content);
        return unreadCount(db, viewer.id).then(count => send(content.replaceAll(unreadMarker, unreadBadge(count))),
          () => send(content));
      };
      // Envio rápido demais: 429 com o que foi digitado, pronto para reenviar.
      const tooFast = (wait: number, fields: URLSearchParams, back: string) => {
        res.setHeader('Retry-After', String(wait));
        html(slowDownPage(wait, path + url.search, fields, back), 429);
      };
      // Canal público de privacidade (LGPD): vale sem login. Só tipo, texto curto e contato opcional; limite de taxa por IP.
      if (path === '/privacidade' || path.startsWith('/privacidade/')) {
        const asPrivacy = (error: unknown) => { if (error instanceof PrivacyError) throw new HttpError(error.status, error.message); throw error; };
        if (method === 'GET' && path === '/privacidade') return html(publicPrivacyPage(await legalDocuments(db, viewer?.id), Boolean(viewer)));
        if (method === 'POST' && path === '/privacidade/solicitar') {
          if (!publicPrivacyLimit.take(clientIp(req))) throw new HttpError(429, 'Limite de solicitações por hora atingido. Tente mais tarde.', 3600);
          const fields = await form(req);
          try {
            const created = await openPublicRequest(db, { kind: fields.get('kind') ?? '', detail: fields.get('detail') ?? '', contact: fields.get('contact') ?? '' });
            return html(publicPrivacyPage(await legalDocuments(db, viewer?.id), Boolean(viewer), { created }), 201);
          } catch (error) {
            if (error instanceof PrivacyError && error.status === 400) return html(publicPrivacyPage(await legalDocuments(db, viewer?.id), Boolean(viewer), { error: error.message }), 400);
            return asPrivacy(error);
          }
        }
        if (method === 'GET' && path === '/privacidade/acompanhar') {
          const found = await trackPublic(db, (url.searchParams.get('protocol') ?? '').trim().toUpperCase(), (url.searchParams.get('code') ?? '').trim());
          if (!found) { const wait = trackFailures.wait(limitKey(req)); if (wait) throw new HttpError(429, later, wait); }
          return html(trackPage(found), found ? 200 : 404);
        }
        const doc = method === 'GET' ? path.match(/^\/privacidade\/documentos\/([0-9a-f-]{36})$/) : null;
        if (doc) {
          const body = await legalBody(db, doc[1]);
          if (!body) throw new HttpError(404, 'Documento indisponível.');
          return html(legalDocumentPage(body));
        }
        throw new HttpError(404, 'Página não encontrada.');
      }
      // Passkeys no login (sem sessão): opções e verificação em JSON. Taxa por IP como as demais rotas de login.
      if (method === 'POST' && (path === '/login/passkey/options' || path === '/login/passkey/verify' || path === '/login/code/passkey/options' || path === '/login/code/passkey/verify')) {
        if (viewer) return jsonReply(res, 409, { error: 'Você já está com a sessão aberta.' });
        if (!passkey.available) return jsonReply(res, 400, { error: passkey.reason });
        limit(rate.passkey, limitKey(req));
        const second = path === '/login/code/passkey/options' || path === '/login/code/passkey/verify';
        const pending = second ? readCookie(req.headers.cookie, challengeCookieName(secure)) : undefined;
        if (second && (!pending || !await challengeLive(db, pending))) return jsonReply(res, 401, { error: 'O login expirou. Entre de novo com e-mail e senha.' });
        if (path === '/login/passkey/options' || path === '/login/code/passkey/options') {
          const options = second ? await secondOptions(db, pending as string, passkey) : await loginOptions(db, passkey);
          return options ? jsonReply(res, 200, options) : jsonReply(res, 404, { error: 'Esta conta não tem passkeys.' });
        }
        const payload = await passkeyPayload(req) as AssertionPayload;
        const result = second ? await completeWithPasskey(db, pending as string, payload, passkey) : await loginWithPasskey(db, payload, passkey);
        if (!result.ok) {
          await log({ action: result.reason === 'clone' ? 'passkey.clone_suspected' : 'passkey.login_failure', actor: result.account, targetKind: result.account ? 'account' : undefined,
            targetRef: result.account, result: 'denied' });
          if (second && (result.reason === 'locked' || result.reason === 'expired')) res.setHeader('Set-Cookie', loginCookie(challengeCookieName(secure), '', 0, secure));
          const error = result.reason === 'clone' ? 'Esta passkey foi recusada por segurança (o contador de assinaturas voltou). Entre com a senha e remova-a em Configurações.'
            : result.reason === 'locked' ? 'Muitas tentativas. Entre de novo com e-mail e senha.'
              : result.reason === 'expired' ? 'O login expirou. Entre de novo com e-mail e senha.' : 'Passkey não reconhecida ou recusada.';
          return jsonReply(res, 401, { error });
        }
        res.setHeader('Set-Cookie', second ? [sessionCookie(result.session, 86_400, secure), loginCookie(challengeCookieName(secure), '', 0, secure)] : sessionCookie(result.session, 86_400, secure));
        await log({ action: 'passkey.login', actor: result.account, targetKind: 'passkey', targetRef: result.passkey });
        await noteDevice(result.account);
        return jsonReply(res, 200, { ok: true, redirect: await needsAgeDeclaration(db, result.account) ? '/age' : '/' });
      }
      if (path === '/login' || path === '/register') {
        const mode = path === '/login' ? 'login' : 'register';
        if (viewer) return redirect(res, '/');
        if (method === 'GET') return html(authPage(mode, mode === 'login' && url.searchParams.get('vinculo') === 'vencido' ? linkExpired : undefined));
        if (method === 'POST') {
          const address = limitKey(req);
          if (mode === 'register') {
            const wait = Math.max(rate.signupCreated.retryAfter(address), rate.signupRefused.retryAfter(address));
            if (wait) throw new HttpError(429, 'Muitos cadastros deste endereço. Tente mais tarde.', wait);
          }
          limit(rate.passwordCost, address);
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
          let loginId = '';
          let passwordHash = ''; // a senha conferida: a sessão só nasce se ela não mudar no caminho
          let rememberedCookie: string | undefined;
          let trustedChecked = false;
          if (mode === 'register') {
            const username = (fields.get('username') ?? '').trim();
            const handle = normalizeUsername(username);
            if ((username && (!handle || reservedUsername(handle))) || !validNickname(name)) {
              return html(authPage(mode, 'Revise o apelido ou o nome de usuário. Alguns nomes são reservados.'), 400);
            }
            if (!fields.has('age')) return html(authPage(mode, `Confirme que você tem pelo menos ${minAge()} anos para criar a conta.`), 400);
            passwordHash = await hashPassword(password);
            try {
              accountId = await db.transaction(async tx => {
                const id = await insertAccount(tx, email, name, passwordHash, username, fields.has('visible'), undefined, fields.has('feed_people'));
                await recordAgeDeclaration(tx, id, 'signup');
                await insertWorkspace(tx, id, `Workspace de ${name}`);
                return id;
              });
              rate.signupCreated.wait(address);
            } catch (error) {
              if (error instanceof PublicCodeExhausted) {
                return html(authPage(mode, 'Não foi possível criar a conta agora. Tente novamente.'), 503);
              }
              if (!isUniqueViolation(error)) throw error;
              // O cadastro abre a sessão na hora, então sucesso e recusa são sempre distinguíveis; o que limita a sondagem é a taxa.
              rate.signupRefused.wait(address);
              return html(authPage(mode, 'Não foi possível criar a conta com esses dados. Se você já tem conta, use Entrar; se escolheu um nome de usuário, tente outro.'), 409);
            }
          } else {
            // Limite por conta no banco (login-limit.ts): a mesma sequência de consultas e o mesmo custo de senha para conta existente ou não.
            loginId = loginKey(email);
            const gate = await loginGate(db, loginId);
            const { rows: [account] } = await db.query<{ id: string; password: string }>(
              'SELECT id, password FROM account WHERE email = $1', [email]
            );
            const matches = await verifyPassword(password, account?.password);
            // Dispositivo lembrado (cookie tb_td_ da conta, só com 2FA) e passkey não esperam: a espera vale só para aparelhos sem essa prova.
            let known = false;
            if (account && matches && await twoFactorActive(db, account.id)) {
              rememberedCookie = readCookie(req.headers.cookie, trustedCookieName(account.id, secure));
              known = Boolean(rememberedCookie) && await useTrustedDevice(db, account.id, rememberedCookie!);
            }
            trustedChecked = known;
            if (!account || !matches || (gate.blocked && !known)) {
              if (!gate.blocked || known) {
                const total = await recordMiss(db, loginId, account?.id, `${deviceLabel(req.headers['user-agent'])} · rede ${ipPrefix(clientIp(req)) ?? 'desconhecida'}`);
                if (account && total === loginMissLimit) await log({ action: 'login.limit', actor: account.id, targetKind: 'account', targetRef: account.id, result: 'denied' });
              }
              await log({ action: 'login.failure', actor: account?.id, targetKind: 'account', targetRef: account?.id, result: 'denied' });
              // Só a falha pesa no endereço: a senha certa de outra pessoa na mesma rede continua entrando.
              const wait = rate.loginFailure.wait(address);
              if (wait) throw new HttpError(429, later, wait);
              return html(authPage(mode, 'E-mail ou senha inválidos. Depois de muitos erros seguidos, aguarde alguns minutos antes de tentar de novo.'), 401);
            }
            if (!gate.blocked) await clearMisses(db, loginId);
            accountId = account.id;
            // Regravar o formato antigo muda o hash guardado: a sessão (samePassword) precisa conferir o novo.
            passwordHash = needsRehash(account.password) ? await upgradePassword(db, account.id, password, account.password) ?? account.password : account.password;
          }
          const changed = () => html(authPage(mode, 'A senha mudou durante a entrada. Entre de novo.'), 401);
          // Conta com verificação em duas etapas: sem sessão até o segundo fator. Um dispositivo lembrado (cookie por conta) dispensa o código.
          let method: AuthMethod = 'password';
          if (mode === 'login' && await twoFactorActive(db, accountId)) {
            const name = trustedCookieName(accountId, secure);
            const remembered = rememberedCookie;
            if (!remembered || !trustedChecked) {
              const challenge = await startChallenge(db, accountId, passwordHash);
              if (!challenge) return changed();
              const cookies = [loginCookie(challengeCookieName(secure), challenge, challengeMaxAge, secure)];
              if (remembered) cookies.push(loginCookie(name, '', 0, secure));
              res.setHeader('Set-Cookie', cookies);
              return redirect(res, '/login/code');
            }
            method = 'trusted'; // o código foi dispensado: sessão sem fator forte para acesso privilegiado (privileged.ts)
          }
          const newToken = await createPasswordSession(db, accountId, method, passwordHash);
          if (!newToken) return changed();
          if (mode === 'login') await log({ action: 'login.success', actor: accountId, targetKind: 'account', targetRef: accountId });
          await noteDevice(accountId);
          res.setHeader('Set-Cookie', sessionCookie(newToken, 86_400, secure));
          // Chave de recuperação: mostrada uma vez, na própria resposta do cadastro feito pelo navegador.
          if (mode === 'register' && req.headers.accept?.includes('text/html')) {
            const shown = await issueFirstKey(db, accountId, newToken);
            if (shown) return html(recoveryKeyPage(shown, 'signup'));
          }
          // Conta anterior à regra de idade mínima: pede a declaração no próximo acesso, sem trancar fora ("agora não" segue para o workspace).
          return redirect(res, mode === 'login' && await needsAgeDeclaration(db, accountId) ? '/age' : '/');
        }
      }
      // "Perdi o acesso" (recovery.ts). Resposta e custo iguais para conta inexistente, sem chave e chave errada.
      if (path === '/recover') {
        if (viewer) return redirect(res, '/');
        if (method === 'GET') return html(recoverPage());
        if (method === 'POST') {
          const address = limitKey(req);
          limit(rate.recovery, address, 'Muitas tentativas deste endereço. Aguarde alguns minutos.');
          limit(rate.passwordCost, address);
          const fields = await form(req);
          const identifier = (fields.get('identifier') ?? '').trim();
          const secret = fields.get('key') ?? '';
          const password = fields.get('password') ?? '';
          if (!identifier || identifier.length > 254 || !secret || secret.length > 64) return html(recoverPage('Confira os dados do formulário.', identifier), 400);
          if (password.length < minPasswordLength || password.length > maxPasswordLength) return html(recoverPage(`A nova senha precisa ter de ${minPasswordLength} a ${maxPasswordLength} caracteres.`, identifier), 400);
          if (password !== (fields.get('confirm') ?? '')) return html(recoverPage('A confirmação não confere com a nova senha.', identifier), 400);
          limit(rate.recoveryAccount, `${address}|${loginKey(identifier)}`, 'Muitas tentativas. Aguarde alguns minutos.');
          const result = await recoverAccount(db, identifier, secret, password);
          if (!result.ok) {
            await log({ action: 'recovery.failure', actor: result.account, targetKind: 'account', targetRef: result.account, result: 'denied' });
            return html(recoverPage('Não foi possível recuperar com esses dados. Confira o e-mail ou usuário e a chave. Um código do responsável só vale depois da espera.', identifier), 400);
          }
          for (const { id, jobs } of result.devices) agents.forgetDevice(id, jobs);
          agents.forgetOwner(result.account);
          await noteDevice(result.account);
          res.setHeader('Set-Cookie', [sessionCookie(result.session, 86_400, secure), loginCookie(trustedCookieName(result.account, secure), '', 0, secure)]);
          return html(recoveryKeyPage(result.shown, 'recovered'));
        }
      }
      if (path === '/login/code') {
        if (viewer) return redirect(res, '/');
        const challengeName = challengeCookieName(secure);
        const pending = readCookie(req.headers.cookie, challengeName);
        const clearChallenge = loginCookie(challengeName, '', 0, secure);
        if (!pending || !await challengeLive(db, pending)) {
          if (pending) res.setHeader('Set-Cookie', clearChallenge);
          if (method === 'GET') return redirect(res, '/login');
          return html(authPage('login', 'O login expirou. Entre de novo com e-mail e senha.'), 401);
        }
        const offer = await pendingHasPasskey(db, pending);
        if (method === 'GET') return html(loginCodePage(url.searchParams.get('recovery') === '1', '', offer));
        if (method === 'POST') {
          limit(rate.codeCost, limitKey(req));
          const fields = await form(req);
          const recovery = fields.get('mode') === 'recovery';
          const code = (fields.get('code') ?? '').trim();
          const shaped = recovery ? isRecoveryShape(code) : /^\d{6}$/.test(code.replace(/\s/g, ''));
          if (!shaped) return html(loginCodePage(recovery, recovery ? 'Digite o código de recuperação completo (16 caracteres; os antigos têm 10).' : 'Digite os 6 dígitos do aplicativo.', offer), 400);
          const { rows: [challenged] } = await db.query<{ account_id: string }>('SELECT account_id::text FROM account_login_challenge WHERE token_hash = $1', [hashToken(pending)]);
          const result = await completeChallenge(db, pending, code, fields.get('remember') === '1', req.headers['user-agent']);
          if (!result.ok) {
            const wait = rate.codeFailure.wait(limitKey(req));
            if (wait) throw new HttpError(429, later, wait);
            if (result.reason !== 'expired') await log({ action: result.reason === 'limited' ? 'login.code_limited' : 'login.code_failure', actor: challenged?.account_id,
              targetKind: 'account', targetRef: challenged?.account_id, result: 'denied' });
            if (result.reason === 'bad') {
              return html(loginCodePage(recovery, `Código inválido ou já usado. Restam ${result.left} tentativa${result.left === 1 ? '' : 's'}.`, offer), 401);
            }
            if (result.reason === 'limited') return html(loginCodePage(recovery, 'Muitas tentativas de código erradas. Aguarde 15 minutos.', offer), 429);
            res.setHeader('Set-Cookie', clearChallenge);
            return html(authPage('login', result.reason === 'locked'
              ? 'Muitos códigos errados. Entre de novo com e-mail e senha.' : 'O login expirou. Entre de novo com e-mail e senha.'), 401);
          }
          const cookies = [sessionCookie(result.session, 86_400, secure), clearChallenge];
          await log({ action: 'login.success', actor: challenged?.account_id, targetKind: 'account', targetRef: challenged?.account_id });
          if (challenged) await noteDevice(challenged.account_id);
          if (result.trusted) await log({ action: 'trusted_device.add', actor: result.trusted.account, targetKind: 'account', targetRef: result.trusted.account });
          if (result.trusted) cookies.push(loginCookie(trustedCookieName(result.trusted.account, secure), result.trusted.token, trustedMaxAge, secure));
          res.setHeader('Set-Cookie', cookies);
          return redirect(res, challenged && await needsAgeDeclaration(db, challenged.account_id) ? '/age' : '/');
        }
        throw new HttpError(405, 'Método não permitido.');
      }
      // Aparelho ligado (device-link.ts): conferido a cada requisição e retomada.
      const phoneCookie = viewer ? readCookie(req.headers.cookie, phoneCookieName(viewer.id, secure)) : undefined;
      const linked = viewer ? await phoneScope(db, viewer.id, token, phoneCookie) : undefined;
      if (linked === 'ended') {
        const next = '/login?vinculo=vencido';
        res.setHeader('Set-Cookie', sessionCookie('', 0, secure));
        if (path === '/link/status') return jsonReply(res, 401, { error: linkExpired, next });
        if (method === 'GET' && req.headers.accept?.includes('text/html')) return redirect(res, next);
        return html(authPage('login', linkExpired), 401);
      }
      const phone = linked;
      if (!viewer) {
        if (method === 'GET' && (path === '/' || path === '/link')) return redirect(res, '/login');
        throw new HttpError(401, 'Entre para continuar.');
      }
      // Declaração de idade mínima (art. 14): a própria conta, sem workspace. Só registra; nunca bloqueia o uso.
      if (path === '/age') {
        if (method === 'GET') return html(agePage(await needsAgeDeclaration(db, viewer.id)));
        if (method !== 'POST') throw new HttpError(405, 'Método não permitido.');
        const fields = await form(req);
        if (!fields.has('age')) return html(agePage(true, `Marque a declaração para registrar, ou escolha "Agora não".`), 400);
        if (await needsAgeDeclaration(db, viewer.id)) {
          const recorded = await db.transaction(async tx => {
            if (!await lockSession(tx, viewer.id, hashToken(token))) return false;
            await recordAgeDeclaration(tx, viewer.id, 'login');
            return true;
          });
          if (!recorded) throw new HttpError(403, 'Sessão inválida.');
          await log({ action: 'age.declare', actor: viewer.id, targetKind: 'account', targetRef: viewer.id });
        }
        return redirect(res, '/');
      }
      if (method === 'POST' && path === '/logout') {
        // Sair encerra a família inteira do token (o atual e o antigo que ainda esteja na janela de tolerância da rotação).
        await db.query("DELETE FROM session WHERE family = (SELECT family FROM session WHERE token_hash = $1) RETURNING pg_notify('talkbyte_access',scope_version::text)", [hashToken(token)]);
        if (viewer) agents.forgetOwner(viewer.id);
        res.setHeader('Set-Cookie', sessionCookie('', 0, secure));
        return redirect(res, '/login');
      }

      // Ligação de voz: antes da escolha do workspace ativo, porque a ligação continua enquanto a pessoa navega (calls.ts confere o acesso).
      if (path === '/call/room' || path === '/call/events' || path === '/call/join' || path === '/call/signal' || path === '/call/mute'
          || path === '/call/alive' || path === '/call/leave' || path === '/call/decline') {
        return await call({ req, res, url, viewer, token, form: limit => form(req, limit), html: render => html(render),
          fail: (status, message, retryAfter) => new HttpError(status, message, retryAfter) });
      }

      // Aparelho ligado não administra computadores, permissões nem outros vínculos: isso continua no computador.
      if (phone && (/^\/(devices|remote|settings\/integrations)(\/|$)/.test(path) || path === '/settings/phones/code' || path === '/settings/phones/decide')) {
        throw new HttpError(403, 'Este aparelho está ligado como celular. Faça isso no computador.');
      }
      if (path === '/link' || path.startsWith('/link/') || path === '/settings/phones' || path.startsWith('/settings/phones/')) {
        const who = { account: viewer.id, token };
        const renderLink = async (error?: string, status = 200) => html(linkPage({
          links: phone ? await ownLinks(db, phone.id) : [], label: deviceLabel(req.headers['user-agent']), error
        }), status);
        const renderPhones = async (extra: Pick<PhonesView, 'issued' | 'error' | 'notice'> = {}, status = 200) => html(phonesPage({
          computers: phone ? [] : await ownComputers(db, viewer.id), phones: await listPhones(db, viewer.id, phone?.id),
          pending: phone ? [] : await pendingFor(db, who), self: phone?.id, origin, desktop: Boolean(desktopKey),
          loopback: ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname),
          cleartext: !secure && !desktopKey && (!isLoopback(url.hostname.replace(/^\[|\]$/g, '')) || !isLoopback(bound() ?? '127.0.0.1')), ...extra
        }), status);
        if (method === 'GET' && path === '/link') return await renderLink();
        if (method === 'GET' && path === '/link/status') {
          return jsonReply(res, 200, { pending: phone ? (await ownLinks(db, phone.id)).filter(item => !item.approved).map(item => item.id) : [] });
        }
        if (method === 'GET' && path === '/settings/phones') return await renderPhones();
        if (method === 'GET' && path === '/settings/phones/status') {
          return jsonReply(res, 200, { pending: phone ? [] : (await pendingFor(db, who)).map(item => item.id) });
        }
        if (method !== 'POST') throw new HttpError(404, 'Página indisponível.');
        const fields = await form(req);
        if (path === '/link') {
          if (desktopKey) throw new HttpError(403, 'Indisponível no aplicativo de computador.');
          if (!linkRedeemLimit.take(viewer.id)) return await renderLink('Muitas tentativas. Aguarde alguns minutos e gere um código novo.', 429);
          const result = await redeemCode(db, who, fields.get('code') ?? '', fields.get('label') ?? '', phoneCookie);
          if (!result.ok) {
            const message = result.reason === 'self' ? 'Este é o navegador que gerou o código. Digite-o no celular.'
              : result.reason === 'limit' ? 'Limite de aparelhos ligados. Revogue um no computador.'
                : result.reason === 'session' ? 'Sessão inválida. Entre de novo.' : 'Código inválido, usado ou vencido. Gere outro no computador.';
            await log({ action: 'device_link.redeem', actor: viewer.id, targetKind: 'account', targetRef: viewer.id, result: 'denied' });
            return await renderLink(message, result.reason === 'session' ? 403 : 400);
          }
          await log({ action: 'device_link.redeem', actor: viewer.id, targetKind: 'device_link', targetRef: result.link });
          res.setHeader('Set-Cookie', loginCookie(phoneCookieName(viewer.id, secure), result.phoneToken, phoneCookieMaxAge, secure));
          return redirect(res, '/link');
        }
        if (path === '/link/open') {
          const id = fields.get('workspace') ?? '';
          if (!uuid.test(id) || !await selectWorkspace(db, viewer.id, token, { select: id })) throw new HttpError(404, 'Workspace indisponível.');
          return redirect(res, '/agent?workspace=' + id);
        }
        if (path === '/settings/phones/code') {
          if (desktopKey) throw new HttpError(403, 'Indisponível no aplicativo de computador.');
          if (!linkIssueLimit.take(viewer.id)) return await renderPhones({ error: 'Muitos códigos gerados. Aguarde alguns minutos.' }, 429);
          const issued = await issueCode(db, who, fields.get('device') ?? '');
          if (!issued) throw new HttpError(404, 'Computador indisponível.');
          return await renderPhones({ issued });
        }
        if (path === '/settings/phones/decide') {
          const id = fields.get('id') ?? '';
          const choice = fields.get('decision');
          if (!uuid.test(id) || (choice !== 'allow' && choice !== 'deny')) throw new HttpError(400, 'Decisão inválida.');
          const done = await decideLink(db, who, id, choice === 'allow');
          if (!done) throw new HttpError(404, 'Pedido indisponível ou vencido.');
          agents.forget(done.jobs);
          await log({ action: choice === 'allow' ? 'device_link.approve' : 'device_link.deny', actor: viewer.id, targetKind: 'device_link', targetRef: id });
          return await renderPhones({ notice: choice === 'allow' ? 'Celular ligado.' : 'Pedido recusado. O aparelho perdeu o acesso.' });
        }
        if (path === '/settings/phones/revoke') {
          const id = fields.get('id') ?? '';
          const done = uuid.test(id) && await revokePhone(db, who, id);
          if (!done) throw new HttpError(404, 'Aparelho indisponível.');
          agents.forget(done.jobs);
          await log({ action: 'device_link.revoke', actor: viewer.id, targetKind: 'device_phone', targetRef: id });
          if (phone?.id === id) {
            res.setHeader('Set-Cookie', [sessionCookie('', 0, secure), loginCookie(phoneCookieName(viewer.id, secure), '', 0, secure)]);
            return redirect(res, '/login');
          }
          return await renderPhones({ notice: 'Aparelho revogado. As sessões dele foram encerradas.' });
        }
        throw new HttpError(404, 'Página indisponível.');
      }

      if (path === '/settings') {
        if (method === 'GET') return await renderSettings();
        if (method === 'POST') {
          const theme = (await form(req)).get('theme');
          if (!isTheme(theme)) throw new HttpError(400, 'Tema inválido.');
          if (!await saveTheme(db, viewer.id, hashToken(token), theme)) throw new HttpError(403, 'Sessão inválida.');
          return redirect(res, '/settings?saved=' + theme);
        }
      }
      async function renderSettings(extra: { exportError?: string; flash?: SecurityFlash; recovery?: RecoveryFlash } = {}, status = 200) {
        const { rows: [prefs] } = await db.query<{ home_page: HomePage; presence_hidden: boolean; username: string; requested: Date | null; due: Date | null;
          kind: 'workspace' | 'community' | null; blocked: string | null }>(`
          SELECT home_page, presence_hidden, username, deletion_requested_at AS requested, deletion_due_at AS due,
            deletion_block_kind AS kind, deletion_block_name AS blocked FROM account WHERE id=$1`, [viewer!.id]);
        const { rows: [others] } = await db.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM session WHERE account_id=$1 AND token_hash<>$2 AND expires_at>now() AND rotated_to IS NULL', [viewer!.id, hashToken(token)]);
        const view = {
          phone: Boolean(phone), username: prefs?.username ?? '', twoFactor: await twoFactorState(db, viewer!.id), otherSessions: others?.n ?? 0,
          trusted: await listTrustedDevices(db, viewer!.id, readCookie(req.headers.cookie, trustedCookieName(viewer!.id, secure))),
          passkeys: await listPasskeys(db, viewer!.id), passkeyUi: { available: passkey.available, reason: passkey.available ? undefined : passkey.reason },
          deletion: prefs?.due && prefs.requested ? { requested: prefs.requested, due: prefs.due,
            blockKind: prefs.kind ?? undefined, blockName: prefs.blocked ?? undefined } : undefined
        };
        const flash = extra.flash ?? (url.searchParams.get('passkey') === 'added' ? { notice: 'Passkey criada. Na próxima vez você pode entrar sem senha.' } : {});
        return html(settingsPage(viewer!.theme, url.searchParams.get('saved') === viewer!.theme, logo,
          { backups: Boolean(desktopKey) && !phone, home: prefs?.home_page ?? 'workspace', homeSaved: url.searchParams.has('home'), presenceHidden: prefs?.presence_hidden ?? false, presenceSaved: url.searchParams.has('presence'), exportError: extra.exportError, exportCode: view.twoFactor.status === 'on', exportStepUp: stepUpControl('export', view),
            security: securitySection(view, flash)
              + recoverySection(await recoveryState(db, viewer!.id, token), { phone: view.phone, twoFactor: view.twoFactor.status === 'on' }, extra.recovery ?? (url.searchParams.has('recovery') ? { notice: url.searchParams.get('recovery') === 'cancelled' ? 'Pedido cancelado.' : 'Chave de recuperação confirmada.' } : {}))
              + deviceLinks(await listAccess(db, viewer!.id)), passkeyScript: passkey.available, danger: dangerSection(view, flash) }), status);
      }
      // Reautenticação por senha, com limite de 5 erros em 15 min por conta guardado no banco (vale entre processos).
      async function confirmPassword(password: string) {
        const result = await checkPassword(db, viewer!.id, password);
        if (result === 'limited') throw new HttpError(429, 'Muitas senhas incorretas. Aguarde alguns minutos.');
        return result === 'ok';
      }
      const codeMessage = (reason: 'code' | 'limited' | 'none') => reason === 'limited'
        ? 'Muitas tentativas de código erradas. Aguarde 15 minutos.' : reason === 'none' ? 'Verificação em duas etapas indisponível. Comece de novo.' : 'Código inválido ou já usado.';
      // Passkey no lugar do código nas ações sensíveis (exportar, excluir, trocar a senha): opções e verificação em JSON. A concessão vale 5 minutos,
      // uma vez, para esta sessão e esta finalidade; a senha continua sendo pedida no envio do formulário.
      if (method === 'POST' && (path === '/settings/stepup/options' || path === '/settings/stepup/verify')) {
        if (!passkey.available) return jsonReply(res, 400, { error: passkey.reason });
        if (!stepUpLimit.take(viewer.id)) return jsonReply(res, 429, { error: 'Muitas tentativas. Aguarde um minuto.' });
        if (path === '/settings/stepup/options') {
          const options = await stepUpOptions(db, viewer.id, token, passkey);
          return options ? jsonReply(res, 200, options) : jsonReply(res, 404, { error: 'Esta conta não tem passkeys.' });
        }
        const payload = await passkeyPayload(req);
        const purpose = typeof payload.purpose === 'string' ? payload.purpose : '';
        if (!isStepUpPurpose(purpose)) return jsonReply(res, 400, { error: 'Finalidade inválida.' });
        const result = await stepUpVerify(db, viewer.id, token, purpose, payload as AssertionPayload, passkey);
        await log({ action: result.ok ? 'stepup.passkey' : 'stepup.passkey_failure', actor: viewer.id, targetKind: 'account', targetRef: viewer.id, result: result.ok ? 'ok' : 'denied' });
        if (!result.ok) return jsonReply(res, result.reason === 'session' ? 403 : 401, { error: result.reason === 'clone' ? 'Esta passkey foi recusada por segurança.' : 'Passkey não reconhecida ou recusada. Tente de novo.' });
        return jsonReply(res, 200, { ok: true });
      }
      if (method === 'GET' && path === '/settings/remote-status') {
        return jsonReply(res, 200, (viewer.notice?.remote ?? []).map(item => ({ id: item.workspace_id, name: item.workspace_name })));
      }
      // Alertas de segurança da conta (security-alerts.ts).
      if (path === '/settings/alerts' && method === 'GET') {
        return html(securityAlertsPage(await listAlerts(db, viewer.id), url.searchParams.get('notme') === '1' ? 'not_me' : url.searchParams.has('seen') ? 'seen' : undefined, Number(url.searchParams.get('ended') ?? 0) || 0));
      }
      if (method === 'POST' && (path === '/settings/alerts/seen' || path === '/settings/alerts/not-me')) {
        const which = ((await form(req)).get('id') ?? 'all').trim();
        if (path === '/settings/alerts/seen') {
          const done = await markSeen(db, viewer.id, token, which);
          if (done === undefined) throw new HttpError(403, 'Sessão inválida.');
          await log({ action: 'alert.seen', actor: viewer.id, targetKind: 'account', targetRef: viewer.id });
          return redirect(res, '/settings/alerts?seen=1');
        }
        const done = await notMe(db, viewer.id, token, which);
        if (!done) throw new HttpError(403, 'Sessão inválida.');
        await log({ action: 'alert.not_me', actor: viewer.id, targetKind: 'account', targetRef: viewer.id });
        return redirect(res, `/settings/alerts?notme=1&ended=${done.revoked}`);
      }
      // A4: preferências de notificação e aparelhos push, por conta.
      if (path === '/settings/notifications') {
        if (method === 'POST') {
          const fields = await form(req);
          if (!await notices.savePreferences(viewer.id, hashToken(token), { restored: fields.has('restored'), estimated: fields.has('estimated') })) {
            throw new HttpError(403, 'Sessão inválida.');
          }
          return redirect(res, '/settings/notifications?saved=1');
        }
        if (method !== 'GET') throw new HttpError(405, 'Método não permitido.');
        return html(notificationsPage({ account: noticeAccount(viewer.id), preferences: await notices.preferences(viewer.id),
          push: { enabled: push.enabled, key: push.enabled ? await push.publicKey() : '' }, devices: await push.list(viewer.id),
          saved: url.searchParams.has('saved'), feed: await feedPreferences(db, viewer.id) }));
      }
      if (method === 'POST' && path === '/settings/notifications/feed') {
        const fields = await form(req);
        if (!await saveFeedPreferences(db, viewer.id, token, { comments: fields.has('comments'), reactions: fields.has('reactions'),
          follows: fields.has('follows'), mentions: fields.has('mentions') })) throw new HttpError(403, 'Sessão inválida.');
        return redirect(res, '/settings/notifications?saved=1');
      }
      if (method === 'POST' && path === '/settings/push/subscribe') {
        const endpoint = (await form(req)).get('endpoint') ?? '';
        const agent = String(req.headers['user-agent'] ?? '');
        const system = /Android|iPhone|iPad|Windows|Mac OS X|Linux/.exec(agent)?.[0] ?? 'Aparelho';
        const browser = /Edg|Firefox|Chrome|Safari/.exec(agent)?.[0] ?? 'navegador';
        if (!await push.subscribe(viewer.id, hashToken(token), endpoint, `${system} · ${browser === 'Edg' ? 'Edge' : browser}`)) {
          throw new HttpError(400, 'Inscrição de notificação recusada.');
        }
        return jsonReply(res, 201, { ok: true });
      }
      if (method === 'POST' && path === '/settings/push/remove') {
        const fields = await form(req);
        const id = fields.get('id') ?? '';
        if (!await push.remove(viewer.id, hashToken(token), { id, endpoint: fields.get('endpoint') ?? undefined })) {
          throw new HttpError(404, 'Inscrição indisponível.');
        }
        if (req.headers.accept === 'application/json') return jsonReply(res, 200, { ok: true });
        return redirect(res, '/settings/notifications');
      }
      // Alvo do clique na notificação: leva à sala num workspace em que a conta administra a própria IA.
      if (method === 'GET' && path === '/notices') {
        const all = await listAccess(db, viewer.id);
        const target = all.find(item => item.role === 'owner') ?? all.find(item => permits(item.role, 'manage'));
        if (!target) throw new HttpError(404, 'Página indisponível.');
        return redirect(res, `/agent?workspace=${target.workspace_id}&room=limits`);
      }
      // Painel de integrações por conta (integrations.ts): permissões por dispositivo, pausa e revogação. Cada mudança entra na trilha na mesma transação.
      if (path === '/settings/integrations' || path.startsWith('/settings/integrations/')) {
        const owned = (await listAccess(db, viewer.id)).filter(item => item.role === 'owner').map(item => ({ id: item.workspace_id, name: item.workspace_name }));
        const renderIntegrations = async (flash?: { notice?: string; error?: string }, status = 200) => {
          const devices = await listIntegrations(db, viewer.id);
          return html(integrationsPage({ devices, announced: new Map(devices.map(device => [device.id, agents.announced(device.id)] as const)), owned, flash }), status);
        };
        if (method === 'GET' && path === '/settings/integrations') {
          const ok = url.searchParams.get('ok');
          const notices: Record<string, string> = { permissions: 'Permissões salvas.', paused: 'Dispositivo desativado. Novas operações são recusadas.', resumed: 'Dispositivo reativado.', revoked: 'Dispositivo revogado.' };
          return await renderIntegrations(ok && notices[ok] ? { notice: notices[ok] } : undefined);
        }
        if (method !== 'POST') throw new HttpError(405, 'Método não permitido.');
        const fields = await form(req);
        const id = fields.get('id') ?? '';
        if (!uuid.test(id)) throw new HttpError(404, 'Dispositivo indisponível.');
        const fail = (result: { reason: 'denied' | 'invalid' }) => result.reason === 'invalid'
          ? renderIntegrations({ error: 'Confira a lista de modelos: até 20 nomes válidos, sem modelos em nuvem.' }, 400)
          : renderIntegrations({ error: 'Dispositivo indisponível ou sessão inválida.' }, 403);
        if (path === '/settings/integrations/permissions') {
          const models = parseModels(fields.get('models') ?? '');
          if (models === undefined) return await fail({ reason: 'invalid' });
          const result = await setDevicePermission(db, viewer.id, token, id, { allowDiagnostic: fields.has('diagnostic'), allowGenerate: fields.has('generate'), models }, { action: 'integration.permission' });
          if (!result.ok) return await fail(result);
          return redirect(res, '/settings/integrations?ok=permissions#device-' + id);
        }
        if (path === '/settings/integrations/pause') {
          const pause = fields.get('mode') === 'pause';
          if (!pause && fields.get('mode') !== 'resume') throw new HttpError(400, 'Pedido inválido.');
          const result = await setDevicePermission(db, viewer.id, token, id, { paused: pause }, { action: pause ? 'integration.pause' : 'integration.resume' });
          if (!result.ok) return await fail(result);
          return redirect(res, `/settings/integrations?ok=${pause ? 'paused' : 'resumed'}#device-${id}`);
        }
        if (path === '/settings/integrations/revoke') {
          const mine = (await listIntegrations(db, viewer.id)).find(device => device.id === id && !device.revoked);
          if (!mine) throw new HttpError(404, 'Dispositivo indisponível.');
          const revoked = await revokeDevices(db, mine.workspaceId, viewer.id, id);
          for (const { id: gone, jobs } of revoked) {
            agents.forgetDevice(gone, jobs);
            await log({ action: 'device.revoke', actor: viewer.id, targetKind: 'device', targetRef: gone, workspace: mine.workspaceId });
          }
          return redirect(res, '/settings/integrations?ok=revoked');
        }
        throw new HttpError(404, 'Página indisponível.');
      }
      if (method === 'POST' && path === '/settings/export') {
        const fields = await form(req);
        const password = fields.get('password') ?? '';
        if (!password || password.length > 128 || !await confirmPassword(password)) {
          await log({ action: 'data.export_failure', actor: viewer.id, targetKind: 'account', targetRef: viewer.id, result: 'denied' });
          return await renderSettings({ exportError: 'Senha incorreta.' }, 403);
        }
        // Com 2FA ativa, a exportação (dados pessoais) também exige o código.
        const factor = await requireFactor(db, viewer.id, token, fields.get('code') ?? '', Date.now(), 'export');
        if (factor === 'session') throw new HttpError(403, 'Sessão inválida.');
        if (factor !== 'ok') await log({ action: 'data.export_failure', actor: viewer.id, targetKind: 'account', targetRef: viewer.id, result: 'denied' });
        if (factor !== 'ok') return await renderSettings({ exportError: codeMessage(factor === 'limited' ? 'limited' : 'code') }, factor === 'limited' ? 429 : 403);
        if (!exportLimit.take(viewer.id)) throw new HttpError(429, 'Limite de 3 exportações por hora. Tente mais tarde.', 3600);
        const exportOptions: ExportOptions = { mode: fields.get('mode') === 'portability' ? 'portability' : 'access', only: fields.getAll('section') };
        await log({ action: 'data.export', actor: viewer.id, targetKind: 'account', targetRef: viewer.id });
        await alertTo(viewer.id, 'data_export');
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': 'attachment; filename="talkbyte-meus-dados.json"' });
        try {
          for await (const chunk of exportChunks(db, viewer.id, exportOptions)) {
            if (res.destroyed) return;
            if (!res.write(chunk)) await Promise.race([once(res, 'drain'), once(res, 'close')]);
          }
          res.end();
        } catch { res.destroy(); }
        return;
      }
      // Segurança da conta. Toda ação sensível reconfirma a senha digitada agora (limite de 5 erros por 15 min por conta).
      const secure2fa = async (area: NonNullable<SecurityFlash['error']>['area'], fields: URLSearchParams, field = 'password') => {
        const password = fields.get(field) ?? '';
        if (!password || password.length > 128 || !await confirmPassword(password)) {
          await renderSettings({ flash: { error: { area, message: 'Senha incorreta.' } } }, 403);
          return false;
        }
        return true;
      };
      // Chave de recuperação (recovery.ts): senha e, com 2FA, código. Nunca por celular ligado (conferido dentro da transação).
      if (method === 'POST' && path === '/settings/recovery') {
        const fields = await form(req);
        const password = fields.get('password') ?? '';
        const fail = (error: string, status: number) => renderSettings({ recovery: { error } }, status);
        if (!password || password.length > 128 || !await confirmPassword(password)) return await fail('Senha incorreta.', 403);
        const result = await createRecoveryKey(db, viewer.id, token, { code: fields.get('code') ?? '', oldKey: fields.get('old') ?? '' });
        if (!result.ok) {
          if (result.reason === 'session') throw new HttpError(403, 'Sessão inválida.');
          if (result.reason === 'old') return await fail('A chave atual não confere. Deixe em branco para pedir uma nova com espera.', 403);
          if (result.reason === 'pending') return await fail('Já há um pedido em espera. Cancele-o antes de pedir outro.', 409);
          return await fail(codeMessage(result.reason), result.reason === 'limited' ? 429 : 403);
        }
        return html(recoveryKeyPage(result.shown, 'settings'));
      }
      if (method === 'POST' && path === '/settings/recovery/confirm') {
        const fields = await form(req);
        if (!fields.has('saved')) throw new HttpError(400, 'Marque que guardou a chave, ou volte sem confirmar.');
        if (!await confirmRecoveryKey(db, viewer.id, token, fields.get('id') ?? '')) throw new HttpError(403, 'Sessão inválida.');
        return redirect(res, fields.get('next') === 'settings' ? '/settings?recovery=confirmed#recovery' : '/');
      }
      if (method === 'POST' && path === '/settings/recovery/download') {
        const key = (await form(req)).get('key') ?? '';
        if (!isKeyShape(key)) throw new HttpError(400, 'Chave inválida.');
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="talkbyte-chave-de-recuperacao.txt"' })
          .end(`Chave de recuperação do TalkByte\r\n${displayKey(normalizeKey(key))}\r\n\r\nUse em "Perdi o acesso", na tela de entrada. Guarde fora do computador e não compartilhe.\r\n`);
        return;
      }
      if (method === 'POST' && path === '/settings/recovery/cancel') {
        const notMeFlag = (await form(req)).get('notme') === '1';
        const done = await cancelRecovery(db, viewer.id, token, notMeFlag);
        if (!done) throw new HttpError(403, 'Sessão inválida.');
        return redirect(res, notMeFlag ? `/settings/alerts?notme=1&ended=${done.revoked}` : '/settings?recovery=cancelled#recovery');
      }
      if (method === 'POST' && path === '/settings/2fa/start') {
        if (!await secure2fa('start', await form(req))) return;
        const { rows: [me] } = await db.query<{ username: string }>('SELECT username FROM account WHERE id=$1', [viewer.id]);
        const started = await startTwoFactor(db, viewer.id, token, me?.username ?? '');
        if (!started.ok) {
          if (started.reason === 'session') throw new HttpError(403, 'Sessão inválida.');
          return await renderSettings({ flash: { error: { area: 'start', message: 'A verificação em duas etapas já está ativa.' } } }, 409);
        }
        return await renderSettings({ flash: { setup: started } });
      }
      if (method === 'POST' && path === '/settings/2fa/confirm') {
        const result = await confirmTwoFactor(db, viewer.id, token, (await form(req)).get('code') ?? '');
        if (!result.ok) {
          if (result.reason === 'session') throw new HttpError(403, 'Sessão inválida.');
          return await renderSettings({ flash: { error: { area: 'confirm', message: codeMessage(result.reason) } } }, result.reason === 'limited' ? 429 : 400);
        }
        await log({ action: 'twofactor.enable', actor: viewer.id, targetKind: 'account', targetRef: viewer.id });
        await alertTo(viewer.id, 'twofactor_enable');
        await rotateNow();
        return await renderSettings({ flash: { codes: result.codes } });
      }
      if (method === 'POST' && path === '/settings/2fa/disable') {
        const fields = await form(req);
        if (!await secure2fa('disable', fields)) return;
        const result = await disableTwoFactor(db, viewer.id, token, fields.get('code') ?? '');
        if (!result.ok) {
          if (result.reason === 'session') throw new HttpError(403, 'Sessão inválida.');
          return await renderSettings({ flash: { error: { area: 'disable', message: codeMessage(result.reason) } } }, result.reason === 'limited' ? 429 : 400);
        }
        await log({ action: 'twofactor.disable', actor: viewer.id, targetKind: 'account', targetRef: viewer.id });
        await alertTo(viewer.id, 'twofactor_disable');
        await rotateNow();
        return await renderSettings({ flash: { notice: 'Verificação em duas etapas desativada. As outras sessões foram encerradas.' } });
      }
      if (method === 'POST' && path === '/settings/2fa/recovery') {
        const fields = await form(req);
        if (!await secure2fa('recovery', fields)) return;
        const result = await regenerateRecovery(db, viewer.id, token, fields.get('code') ?? '');
        if (!result.ok) {
          if (result.reason === 'session') throw new HttpError(403, 'Sessão inválida.');
          return await renderSettings({ flash: { error: { area: 'recovery', message: codeMessage(result.reason) } } }, result.reason === 'limited' ? 429 : 400);
        }
        await log({ action: 'twofactor.recovery', actor: viewer.id, targetKind: 'account', targetRef: viewer.id });
        return await renderSettings({ flash: { codes: result.codes, regenerated: true } });
      }
      // Passkeys (Configurações, Segurança). Criar e remover reconfirmam a senha digitada agora e, com 2FA ativa, um código.
      if (method === 'POST' && path === '/settings/passkeys/options') {
        if (!passkey.available) return jsonReply(res, 400, { error: passkey.reason });
        const fields = await form(req);
        const password = fields.get('password') ?? '';
        let sure = false;
        try { sure = Boolean(password) && password.length <= 128 && await confirmPassword(password); } catch (error) {
          if ((error instanceof HttpError && error.status === 429) || error instanceof PasswordBusy) return jsonReply(res, error.status, { error: error.message });
          throw error;
        }
        if (!sure) return jsonReply(res, 403, { error: 'Senha incorreta.' });
        const factor = await requireFactor(db, viewer.id, token, fields.get('code') ?? '');
        if (factor === 'session') return jsonReply(res, 403, { error: 'Sessão inválida.' });
        if (factor !== 'ok') return jsonReply(res, factor === 'limited' ? 429 : 403, { error: codeMessage(factor === 'limited' ? 'limited' : 'code') });
        const { rows: [me] } = await db.query<{ username: string }>('SELECT username FROM account WHERE id=$1', [viewer.id]);
        const options = await registrationOptions(db, viewer.id, token, passkey, { username: me?.username ?? '', name: viewer.name });
        if ('error' in options) return jsonReply(res, options.error === 'limit' ? 409 : 403, { error: options.error === 'limit' ? 'Limite de passkeys atingido.' : 'Sessão inválida.' });
        return jsonReply(res, 200, options);
      }
      if (method === 'POST' && path === '/settings/passkeys/register') {
        if (!passkey.available) return jsonReply(res, 400, { error: passkey.reason });
        const payload = await passkeyPayload(req);
        const result = await registerPasskey(db, viewer.id, token, { clientDataJSON: payload.clientDataJSON, attestationObject: payload.attestationObject, label: payload.label }, passkey, req.headers['user-agent']);
        if (!result.ok) {
          await log({ action: 'passkey.register', actor: viewer.id, targetKind: 'account', targetRef: viewer.id, result: 'failed' });
          const messages = { session: 'Sessão inválida.', challenge: 'O desafio venceu ou já foi usado. Tente de novo.', invalid: `A passkey não passou na verificação${result.detail ? ` (${result.detail})` : ''}.`,
            duplicate: 'Esta passkey já está cadastrada.', limit: 'Limite de passkeys atingido.' };
          return jsonReply(res, result.reason === 'session' ? 403 : result.reason === 'duplicate' || result.reason === 'limit' ? 409 : 400, { error: messages[result.reason] });
        }
        await log({ action: 'passkey.register', actor: viewer.id, targetKind: 'passkey', targetRef: result.id });
        await alertTo(viewer.id, 'passkey_add');
        await rotateNow();
        return jsonReply(res, 200, { ok: true });
      }
      if (method === 'POST' && path === '/settings/passkeys/remove') {
        const fields = await form(req);
        const id = fields.get('id') ?? '';
        if (!uuid.test(id)) throw new HttpError(400, 'Passkey inválida.');
        if (!await secure2fa('passkey', fields)) return;
        const factor = await requireFactor(db, viewer.id, token, fields.get('code') ?? '');
        if (factor === 'session') throw new HttpError(403, 'Sessão inválida.');
        if (factor !== 'ok') return await renderSettings({ flash: { error: { area: 'passkey', message: codeMessage(factor === 'limited' ? 'limited' : 'code') } } }, factor === 'limited' ? 429 : 403);
        const result = await removePasskey(db, viewer.id, token, id);
        if (!result.ok) throw new HttpError(403, 'Sessão inválida.');
        if (result.removed) { await log({ action: 'passkey.remove', actor: viewer.id, targetKind: 'passkey', targetRef: id }); await alertTo(viewer.id, 'passkey_remove'); await rotateNow(); }
        return await renderSettings({ flash: { notice: result.removed ? 'Passkey removida. O aparelho dela não consegue mais entrar na sua conta. As outras sessões foram encerradas.' : 'Essa passkey já tinha sido removida.' } });
      }
      if (method === 'POST' && (path === '/settings/trusted/remove' || path === '/settings/trusted/remove-all')) {
        const id = path === '/settings/trusted/remove-all' ? 'all' : (await form(req)).get('id') ?? '';
        if (id !== 'all' && !uuid.test(id)) throw new HttpError(400, 'Dispositivo inválido.');
        const name = trustedCookieName(viewer.id, secure);
        const result = await removeTrustedDevices(db, viewer.id, token, id, readCookie(req.headers.cookie, name));
        if (!result.ok) throw new HttpError(403, 'Sessão inválida.');
        if (result.own) res.setHeader('Set-Cookie', loginCookie(name, '', 0, secure));
        await log({ action: 'trusted_device.remove', actor: viewer.id, targetKind: id === 'all' ? 'account' : 'trusted_device', targetRef: id === 'all' ? viewer.id : id });
        const notice = id === 'all' ? (result.removed ? 'Todos os dispositivos lembrados foram removidos.' : 'Não havia dispositivos lembrados.')
          : result.removed ? 'Dispositivo removido. No próximo login nele será pedido o código.' : 'Esse dispositivo já tinha sido removido.';
        return await renderSettings({ flash: { notice } });
      }
      if (method === 'POST' && path === '/settings/sessions/revoke-others') {
        const { rows: [valid] } = await db.query('SELECT 1 FROM session WHERE token_hash=$1 AND account_id=$2 AND expires_at>now()', [hashToken(token), viewer.id]);
        if (!valid) throw new HttpError(403, 'Sessão inválida.');
        await db.query("DELETE FROM session WHERE account_id=$1 AND token_hash<>$2 RETURNING pg_notify('talkbyte_access',scope_version::text)", [viewer.id, hashToken(token)]);
        await log({ action: 'session.revoke_others', actor: viewer.id, targetKind: 'account', targetRef: viewer.id });
        return await renderSettings({ flash: { notice: 'As outras sessões foram encerradas.' } });
      }
      if (method === 'POST' && path === '/settings/password') {
        const fields = await form(req);
        if (!await secure2fa('password', fields, 'current')) return;
        const current = fields.get('current') ?? '';
        const next = fields.get('password') ?? '';
        const removePasskeys = fields.get('passkeys') === 'remove';
        const fail = (message: string, status = 400) => renderSettings({ flash: { error: { area: 'password', message }, removePasskeys } }, status);
        if (next.length < minPasswordLength || next.length > maxPasswordLength) return await fail(`A nova senha precisa ter de ${minPasswordLength} a ${maxPasswordLength} caracteres.`);
        if (next !== (fields.get('confirm') ?? '')) return await fail('A confirmação não confere com a nova senha.');
        if (next === current) return await fail('A nova senha precisa ser diferente da atual.');
        const result = await changePassword(db, viewer.id, token, next, fields.get('code') ?? '', Date.now(), { removePasskeys });
        if (!result.ok) {
          if (result.reason === 'session') throw new HttpError(403, 'Sessão inválida.');
          await log({ action: 'password.change_failure', actor: viewer.id, targetKind: 'account', targetRef: viewer.id, result: 'denied' });
          return await fail(codeMessage(result.reason), result.reason === 'limited' ? 429 : 403);
        }
        await log({ action: 'password.change', actor: viewer.id, targetKind: 'account', targetRef: viewer.id });
        await alertTo(viewer.id, 'password_change');
        for (const { id, jobs } of result.devices) {
          agents.forgetDevice(id, jobs);
          await log({ action: 'device.revoke', actor: viewer.id, targetKind: 'device', targetRef: id });
        }
        if (result.passkeysRemoved) await alertTo(viewer.id, 'passkey_remove');
        await rotateNow();
        const sessions = result.revoked === 0 ? 'Nenhuma outra sessão estava aberta.' : result.revoked === 1 ? '1 outra sessão foi encerrada.' : `${result.revoked} outras sessões foram encerradas.`;
        const due = result.deletionDue ? ` Atenção: a exclusão da conta continua agendada para ${dateText(result.deletionDue)}. Ela só é cancelada se você cancelar.` : '';
        const computers = result.devices.length ? ` ${result.devices.length === 1 ? '1 computador do Bridge foi revogado' : `${result.devices.length} computadores do Bridge foram revogados`}: pareie de novo.` : ' Computadores do Bridge e aparelhos ligados, se houver, precisam ser ligados de novo.';
        const keys = result.passkeysRemoved ? ' As passkeys foram removidas.' : result.passkeysLeft ? ` Atenção: ${result.passkeysLeft === 1 ? '1 passkey continua' : `${result.passkeysLeft} passkeys continuam`} valendo. Se não reconhecer alguma, remova-a.` : '';
        return await renderSettings({ flash: { notice: `Senha alterada. ${sessions}${computers}${keys}${due}` } });
      }
      // Exclusão agendada (carência de 7 dias). Não existe mais exclusão imediata.
      if (method === 'POST' && path === '/settings/deletion/request') {
        const fields = await form(req);
        if (!await secure2fa('request', fields)) return;
        const result = await requestDeletion(db, viewer.id, token, fields.get('username') ?? '', fields.get('code') ?? '');
        if (!result.ok) {
          if (result.reason === 'session') throw new HttpError(403, 'Sessão inválida.');
          const message = result.reason === 'username' ? 'O nome de usuário digitado não confere.'
            : codeMessage(result.reason);
          return await renderSettings({ flash: { error: { area: 'request', message } } }, result.reason === 'username' ? 400 : result.reason === 'limited' ? 429 : 403);
        }
        await log({ action: 'account.deletion_request', actor: viewer.id, targetKind: 'account', targetRef: viewer.id });
        await alertTo(viewer.id, 'deletion_request');
        return redirect(res, '/settings#delete');
      }
      if (method === 'POST' && path === '/settings/deletion/cancel') {
        const fields = await form(req);
        if (!await secure2fa('cancel', fields)) return;
        if (!await cancelDeletion(db, viewer.id, token)) throw new HttpError(403, 'Sessão inválida.');
        await log({ action: 'account.deletion_cancel', actor: viewer.id, targetKind: 'account', targetRef: viewer.id });
        return redirect(res, '/settings');
      }

      if (method === 'POST' && path === '/settings/presence') {
        const choice = (await form(req)).get('presence');
        if (choice !== 'visible' && choice !== 'hidden') throw new HttpError(400, 'Opção de presença inválida.');
        if (!await setPresenceHidden(db, viewer.id, token, choice === 'hidden')) throw new HttpError(403, 'Sessão inválida.');
        liveHub(db).presence.setHidden(viewer.id, choice === 'hidden');
        return redirect(res, '/settings?presence=1');
      }
      if (method === 'POST' && path === '/settings/home') {
        const home = (await form(req)).get('home');
        if (!isHomePage(home) || home === 'github') throw new HttpError(400, 'Tela inicial inválida.');
        if (!await setHomePage(db, viewer.id, token, home)) throw new HttpError(403, 'Sessão inválida.');
        return redirect(res, '/settings?home=1');
      }

      // Central de privacidade (LGPD). Tudo é da própria conta; a fila só abre para responsáveis (TALKBYTE_PRIVACY_OFFICERS) e donos de workspace.
      if (path === '/settings/privacy' || path.startsWith('/settings/privacy/')) {
        const asPrivacy = (error: unknown): never => { if (error instanceof PrivacyError) throw new HttpError(error.status, error.message); throw error; };
        const center = async (extra: { notice?: string; error?: string; opened?: string } = {}, status = 200) => {
          const mine = viewer.id;
          const [overview, preferences, history, sessions, requests, legal, ownerRequests, counts] = await Promise.all([
            privacyOverview(db, mine), privacyPreferences(db, mine), consentHistory(db, mine), listSessions(db, mine, token), listMine(db, mine),
            legalDocuments(db, mine), workspaceRequests(db, mine), officerCounts(db, mine)]);
          const incidents = await incidentCounts(db, mine);
          const incidentNotices = await noticeSummary(db, mine);
          const age = { needed: await needsAgeDeclaration(db, mine), minAge: minAge() };
          if (!overview) throw new HttpError(403, 'Sessão inválida.');
          const { rows: workspaces } = await db.query<{ id: string; name: string }>(`SELECT w.id::text AS id, w.name FROM workspace_access a
            JOIN workspace w ON w.id = a.workspace_id WHERE a.account_id = $1 ORDER BY w.name, w.id LIMIT 50`, [mine]);
          return html(privacyCenterPage({ overview, preferences, history, sessions, requests, workspaces, legal, ownerRequests, officer: counts, incidents, incidentNotices, age, ...extra }), status);
        };
        if (method === 'GET' && path === '/settings/privacy') {
          return await center({ opened: /^LGPD-[0-9]{4}-[A-Z0-9]{8}$/.test(url.searchParams.get('opened') ?? '') ? url.searchParams.get('opened') ?? undefined : undefined,
            notice: url.searchParams.has('ok') ? 'Alteração registrada.' : undefined });
        }
        if (method === 'POST' && path === '/settings/privacy/correct') {
          const fields = await form(req);
          const { rows: [me] } = await db.query<{ discoverable: boolean }>('SELECT discoverable FROM account WHERE id=$1', [viewer.id]);
          try {
            if (!me || !await editProfile(db, viewer.id, token, (fields.get('username') ?? '').trim(), (fields.get('name') ?? '').trim(), me.discoverable)) {
              return await center({ error: 'Revise o apelido e o nome de usuário.' }, 400);
            }
          } catch (error) {
            if (isUniqueViolation(error)) return await center({ error: 'Nome de usuário indisponível.' }, 409);
            throw error;
          }
          return redirect(res, '/settings/privacy?ok=1');
        }
        if (method === 'POST' && path === '/settings/privacy/preference') {
          const fields = await form(req);
          const purpose = fields.get('purpose');
          const choice = fields.get('choice');
          if (!isPurpose(purpose) || (choice !== 'on' && choice !== 'off')) throw new HttpError(400, 'Preferência inválida.');
          if (!await setPreference(db, viewer.id, token, purpose, choice === 'on')) throw new HttpError(403, 'Sessão inválida.');
          if (purpose === 'presence') liveHub(db).presence.setHidden(viewer.id, choice === 'off');
          return redirect(res, '/settings/privacy?ok=1#preferences');
        }
        if (method === 'POST' && path === '/settings/privacy/sessions/revoke') {
          const id = (await form(req)).get('id') ?? '';
          if (!await revokeSession(db, viewer.id, token, id)) throw new HttpError(404, 'Sessão indisponível.');
          await log({ action: 'session.revoke', actor: viewer.id, targetKind: 'session', targetRef: id });
          return redirect(res, '/settings/privacy?ok=1#sessions');
        }
        if (method === 'POST' && path === '/settings/privacy/documents/accept') {
          if (!await acceptLegal(db, viewer.id, token, (await form(req)).get('id') ?? '')) throw new HttpError(404, 'Documento indisponível.');
          return redirect(res, '/settings/privacy?ok=1#documents');
        }
        if (method === 'POST' && path === '/settings/privacy/requests') {
          limitForm('privacy', viewer.id);
          const fields = await form(req);
          try {
            const protocol = await openRequest(db, viewer.id, token, { kind: fields.get('kind') ?? '', detail: fields.get('detail') ?? '',
              scope: fields.get('scope') ?? '', workspace: fields.get('workspace') ?? '' });
            return redirect(res, `/settings/privacy?opened=${protocol}#requests`);
          } catch (error) {
            if (error instanceof PrivacyError && error.status === 400) return await center({ error: error.message }, 400);
            return asPrivacy(error);
          }
        }
        const mineRoute = path.match(/^\/settings\/privacy\/requests\/(LGPD-[0-9]{4}-[A-Z0-9]{8})(\/withdraw)?$/);
        if (mineRoute) {
          if (method === 'GET' && !mineRoute[2]) {
            const found = await getMine(db, viewer.id, mineRoute[1]);
            if (!found) throw new HttpError(404, 'Solicitação indisponível.');
            return html(requestPage(found, !found.request.closed));
          }
          if (method === 'POST' && mineRoute[2]) {
            if (!await withdrawRequest(db, viewer.id, token, mineRoute[1])) throw new HttpError(404, 'Solicitação indisponível.');
            return redirect(res, `/settings/privacy/requests/${mineRoute[1]}`);
          }
        }
        // Trilha de auditoria operacional (LGPD, seção 12): só responsável com 2FA ativa; os demais recebem 404.
        if (path === '/settings/privacy/audit') {
          if (method !== 'GET') throw new HttpError(405, 'Método não permitido.');
          const filter = Object.fromEntries(['action', 'actor', 'result', 'from', 'to', 'correlation', 'cursor']
            .map(key => [key, (url.searchParams.get(key) ?? '').trim().slice(0, 200)] as const).filter(([, value]) => value));
          try {
            const trail = await queryTrail(db, viewer.id, token, filter);
            if (!filter.cursor) await log({ action: 'audit.view', actor: viewer.id });
            return html(auditPage(trail, filter));
          } catch (error) {
            if (error instanceof PrivacyError && error.status === 400) return html(auditPage({ rows: [] }, filter, error.message), 400);
            return asPrivacy(error);
          }
        }
        // Integridade da trilha (encadeamento por hash) e revogação emergencial (LGPD, seções 12 e 13): só responsável com 2FA ativa.
        if (path === '/settings/privacy/audit/verify' || path === '/settings/privacy/emergency') {
          const emergency = path === '/settings/privacy/emergency';
          if (!isOfficer(viewer.id)) throw new HttpError(404, 'Página indisponível.');
          if (emergency) await refusePhone(db, hashToken(token));
          if (method === 'GET') {
            await requireActiveFactor(db, viewer.id, 'officer', token);
            return html(emergency ? emergencyPage({}, {}, await emergencyFactors(db, viewer.id, passkey)) : verifyPage(undefined));
          }
          if (method !== 'POST') throw new HttpError(405, 'Método não permitido.');
          if (!emergency) {
            if (!verifyLimit.take(viewer.id)) throw new HttpError(429, 'Aguarde um minuto para verificar de novo.', 60);
            try {
              const report = await verifyForOfficer(db, viewer.id, token);
              await log({ action: 'audit.verify', actor: viewer.id, result: report.ok ? 'ok' : 'failed' });
              const head = await checkHeadFile(db, process.env.TALKBYTE_AUDIT_HEAD_FILE).catch(() => ({ state: 'unreadable' as const, lines: 0, fileSeq: null, dbSeq: null }));
              return html(verifyPage(report, '', head));
            } catch (error) { return asPrivacy(error); }
          }
          const fields = await form(req);
          const target = (fields.get('account') ?? '').trim().toLowerCase();
          const input = { account: target, passkeys: fields.has('passkeys'), incident: fields.get('incident') ?? '', phrase: fields.get('phrase') ?? '' };
          const refuse = async (message: string, status: number) => {
            await log({ action: 'emergency.revoke_failure', actor: viewer.id, targetKind: target ? 'account' : 'platform', targetRef: /^[0-9a-f-]{36}$/.test(target) ? target : undefined, result: 'denied' });
            return html(emergencyPage({ error: message }, { account: target }, await emergencyFactors(db, viewer.id, passkey)), status);
          };
          // Conta e sessão com fator forte antes de gastar a senha, o código ou a concessão da passkey.
          await requireActiveFactor(db, viewer.id, 'officer', token);
          // A frase vem antes da senha e do código: um erro de digitação não gasta o código da 2FA.
          if (input.phrase.trim() !== expectedPhrase(target || undefined)) return await refuse(`Digite a frase de confirmação exatamente: ${expectedPhrase(target || undefined)}`, 400);
          const password = fields.get('password') ?? '';
          if (!password || password.length > 128 || !await confirmPassword(password)) return await refuse('Senha incorreta.', 403);
          // Código do aplicativo OU, com o campo vazio, a passkey (concessão de uso único da finalidade 'emergency', /settings/stepup).
          const factor = await requireStrongFactor(db, viewer.id, token, fields.get('code') ?? '', Date.now(), 'emergency');
          if (factor === 'session') throw new HttpError(403, 'Sessão inválida.');
          if (factor !== 'ok') return await refuse(codeMessage(factor === 'limited' ? 'limited' : 'code'), factor === 'limited' ? 429 : 403);
          try {
            const done = await emergencyRevoke(db, viewer.id, token, input);
            return html(emergencyPage({ done, scope: target ? 'uma conta' : 'todas as contas', incident: input.incident.trim().toUpperCase() || undefined }, {}, await emergencyFactors(db, viewer.id, passkey)));
          } catch (error) {
            if (error instanceof PrivacyError && error.status !== 403 && error.status !== 404 || (error instanceof PrivacyError && error.status === 404 && target)) return await refuse(error.message, error.status);
            return asPrivacy(error);
          }
        }
        // Registro de incidentes (LGPD, seção 13): só responsável com 2FA ativa; os demais recebem 404.
        const incidentRoute = path.match(/^\/settings\/privacy\/incidents(?:\/(INC-[0-9]{4}-[A-Z0-9]{8})(?:\/(classify|impact|risk|containment|decide|communicated|note|close|export|workspaces))?)?$/);
        if (incidentRoute) {
          const [, code, verb] = incidentRoute;
          const all = url.searchParams.has('all');
          const showIncident = async (error = '', status = 200) => {
            const found = await getIncident(db, viewer.id, token, code);
            if (!found) throw new HttpError(404, 'Incidente indisponível.');
            return html(incidentPage(found, error, url.searchParams.has('ok') && !error ? 'Alteração registrada na linha do tempo.' : '', platformScope, await listFlagged(db, code)), status);
          };
          try {
            if (!code) {
              if (method === 'GET') {
                const rows = await listIncidents(db, viewer.id, token, all ? 'all' : 'open');
                await log({ action: 'incident.view', actor: viewer.id, targetKind: 'incident_list' });
                return html(incidentListPage(rows, all));
              }
              if (method === 'POST') {
                const fields = await form(req);
                const created = await openIncident(db, viewer.id, token, { title: fields.get('title') ?? '', summary: fields.get('summary') ?? '', category: fields.get('category') ?? '',
                  severity: fields.get('severity') ?? '', detected: fields.get('detected') ?? '', occurred: fields.get('occurred') ?? '' });
                return redirect(res, `/settings/privacy/incidents/${created}?ok=1`);
              }
              throw new HttpError(405, 'Método não permitido.');
            }
            if (!verb) {
              if (method !== 'GET') throw new HttpError(405, 'Método não permitido.');
              const response = await showIncident();
              await log({ action: 'incident.view', actor: viewer.id, targetKind: 'incident', targetRef: code });
              return response;
            }
            if (method !== 'POST') throw new HttpError(405, 'Método não permitido.');
            const fields = await form(req);
            if (verb === 'export') {
              const exported = await exportIncident(db, viewer.id, token, code);
              if (!exported) throw new HttpError(404, 'Incidente indisponível.');
              res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${code}.json"` }).end(JSON.stringify(exported, null, 2));
              return;
            }
            const text = (name: string) => fields.get(name) ?? '';
            if (verb === 'classify') await classifyIncident(db, viewer.id, token, code, { severity: text('severity'), category: text('category') });
            else if (verb === 'impact') await setImpact(db, viewer.id, token, code, { categories: fields.getAll('categories'), count: text('count'), basis: text('basis') });
            else if (verb === 'risk') await assessRisk(db, viewer.id, token, code, { criteria: fields.getAll('criteria'), relevant: text('relevant'), notes: text('notes') });
            else if (verb === 'containment') await setContainment(db, viewer.id, token, code, { state: text('state'), note: text('note') });
            else if (verb === 'decide') await decideNotice(db, viewer.id, token, code, { notice: text('notice'), decision: text('decision'), reason: text('reason') });
            else if (verb === 'communicated') await markCommunicated(db, viewer.id, token, code, { notice: text('notice'), reference: text('reference') });
            else if (verb === 'note') await addNote(db, viewer.id, token, code, { note: text('note') });
            else if (verb === 'workspaces') await flagWorkspaces(db, viewer.id, token, code, { workspaces: text('workspaces'), message: text('message') });
            else await closeIncident(db, viewer.id, token, code, { lessons: text('lessons') });
            return redirect(res, `/settings/privacy/incidents/${code}?ok=1`);
          } catch (error) {
            if (error instanceof PrivacyError && (error.status === 400 || error.status === 409)) {
              if (!code) return html(incidentListPage(await listIncidents(db, viewer.id, token, 'open'), false, error.message), error.status);
              return await showIncident(error.message, error.status);
            }
            return asPrivacy(error);
          }
        }
        // Fila administrativa. Responsável de privacidade vê tudo; dono de workspace só os pedidos dos próprios workspaces.
        if (path === '/settings/privacy/queue' && method === 'GET') {
          if (!isOfficer(viewer.id)) throw new HttpError(404, 'Página indisponível.');
          return html(queuePage(await privacyQueue(db, viewer.id, token, url.searchParams.has('all') ? 'all' : 'open'), url.searchParams.has('all')));
        }
        const queueRoute = path.match(/^\/settings\/privacy\/queue\/(LGPD-[0-9]{4}-[A-Z0-9]{8})(?:\/(decide|escalate|block|release))?$/);
        if (queueRoute) {
          const protocol = queueRoute[1];
          const role = isOfficer(viewer.id) ? 'officer' as const : 'controller' as const;
          const show = async (error = '', status = 200) => {
            const found = role === 'officer' ? await queueItem(db, viewer.id, token, protocol) : await workspaceItem(db, viewer.id, protocol);
            if (!found) throw new HttpError(404, 'Solicitação indisponível.');
            return html(queueItemPage(found, role, error), status);
          };
          if (method === 'GET' && !queueRoute[2]) return await show();
          if (method === 'POST' && queueRoute[2]) {
            const fields = await form(req);
            try {
              if (queueRoute[2] === 'decide') await decideRequest(db, viewer.id, token, protocol, fields.get('decision') ?? '', fields.get('response') ?? '');
              else if (queueRoute[2] === 'block' || queueRoute[2] === 'release') await setProcessingBlock(db, viewer.id, token, protocol, queueRoute[2] === 'block');
              else await escalateRequest(db, viewer.id, token, protocol);
            } catch (error) {
              if (error instanceof PrivacyError && error.status === 400) return await show(error.message, 400);
              return asPrivacy(error);
            }
            return redirect(res, `/settings/privacy/queue/${protocol}`);
          }
        }
        throw new HttpError(404, 'Página não encontrada.');
      }

      if (path === '/dashboard' || path === '/dashboard/read') {
        if (method === 'POST' && path === '/dashboard/read') {
          const active = viewer.active;
          if (!active || active.blocked || !await markAllRead(db, active.workspace_id, viewer.id, token)) throw new HttpError(403, 'Sessão inválida.');
          return redirect(res, '/dashboard?read=1');
        }
        if (method === 'GET' && path === '/dashboard') {
          const since = await touchVisit(db, viewer.id, token);
          if (!since) throw new HttpError(403, 'Sessão inválida.');
          // Workspace que exige 2FA e a conta ainda não tem: o painel não mostra canais, conversas nem menções dele.
          const shown = viewer.active?.blocked ? undefined : viewer.active;
          const data = await loadDashboard(db, viewer.id, shown?.workspace_id, since);
          return html(dashboardPage(viewer, shown, data, viewer.active?.blocked ? 'Este workspace exige verificação em duas etapas. Ative em Configurações, Segurança.' : '', false,
            url.searchParams.has('read') ? 'Tudo marcado como lido.' : ''));
        }
        throw new HttpError(405, 'Método não permitido.');
      }

      if (method === 'GET' && path === '/goto.json') {
        if (!gotoLimit.take(viewer.id)) throw new HttpError(429, 'Muitas aberturas seguidas. Aguarde um minuto.', 60);
        const active = viewer.active;
        const items = await gotoItems(db, viewer.id, active, await listAccess(db, viewer.id),
          active ? hashToken(viewer.scope + ':' + active.access_version) : '', Boolean(phone));
        return jsonReply(res, 200, { items });
      }
      if (path === '/saved') {
        const older = (item: Awaited<ReturnType<typeof listSaved>>[number]) =>
          olderParam(db, item.kind, (item.conversation ?? item.parent ?? item.channel)!, item.message);
        if (method === 'GET') {
          const items = await listSaved(db, viewer.id);
          // O link direto só vale para o workspace ativo desta sessão; os demais passam por "abrir", que troca de workspace antes.
          const linked = await Promise.all(items.map(async item => item.workspace === viewer.active?.workspace_id ? { ...item, href: savedHref(item, await older(item)) } : item));
          const notices: Record<string, string> = { done: 'Marcado como concluído.', reopen: 'Reaberto.', remove: 'Removido dos salvos.' };
          return html(savedPage(linked, notices[url.searchParams.get('ok') ?? '']));
        }
        if (method !== 'POST') throw new HttpError(405, 'Método não permitido.');
        const fields = await form(req, 1024);
        const id = fields.get('id') ?? '';
        const action = fields.get('action');
        if (!validCursor(id) || (action !== 'done' && action !== 'reopen' && action !== 'remove' && action !== 'open')) throw new HttpError(404, 'Item indisponível.');
        limit(rate.toggle, viewer.id);
        if (action === 'open') {
          const [item] = await listSaved(db, viewer.id, id);
          if (!item || !await selectWorkspace(db, viewer.id, token, { select: item.workspace })) throw new HttpError(404, 'Item indisponível.');
          return redirect(res, savedHref(item, await older(item)));
        }
        if (!await changeSaved(db, viewer.id, token, id, action)) throw new HttpError(404, 'Item indisponível.');
        return redirect(res, '/saved?ok=' + action);
      }
      // Foto de perfil (photos.ts). Sem permissão e sem foto respondem o mesmo 404.
      const avatarMatch = method === 'GET' ? path.match(/^\/avatars\/([0-9a-f-]{36})(\/animated)?$/) : null;
      if (avatarMatch) {
        if (!await sendPhoto(db, req, res, viewer.id, avatarMatch[1], Boolean(avatarMatch[2]))) throw new HttpError(404, 'Imagem indisponível.');
        return;
      }
      type ProfileExtra = { photo?: { error?: string; notice?: string }; error?: string; saved?: boolean };
      async function renderProfile(extra: ProfileExtra = {}, status = 200, found?: Parameters<typeof profilePage>[1]) {
        const { rows: [me] } = await db.query<Profile>('SELECT username,name,public_code,discoverable,feed_people FROM account WHERE id=$1', [viewer!.id]);
        const { rows: [current] } = await db.query<{ animated: boolean }>('SELECT animated FROM account_photo WHERE account_id=$1', [viewer!.id]);
        const own = (await visibleStatuses(db, viewer!.id, [viewer!.id])).get(viewer!.id);
        return html(profilePage(me, found, { account: viewer!.id, current: Boolean(current), animated: Boolean(current?.animated), ...extra.photo },
          statusForm(own, extra.error, extra.saved), found ? statusLine(await statusOfUsername(db, viewer!.id, found.username)) : ''), status);
      }
      if (method === 'POST' && path === '/profile/status') {
        limitForm('status', viewer.id);
        const fields = await form(req, 2048);
        if (fields.has('clear')) {
          if (!await clearStatus(db, viewer.id, token)) throw new HttpError(403, 'Sessão inválida.');
        } else {
          const value = checkStatus({ emoji: fields.get('emoji') ?? '', body: fields.get('body') ?? '', duration: fields.get('duration') ?? '' });
          if ('error' in value) return await renderProfile({ error: value.error }, 400);
          if (!await setStatus(db, viewer.id, token, value)) throw new HttpError(403, 'Sessão inválida.');
        }
        return redirect(res, '/profile?status=1#status');
      }
      if (method === 'POST' && path === '/profile/photo') {
        if (!photoLimit.take(viewer.id)) throw new HttpError(429, 'Muitos envios de foto. Aguarde alguns minutos.', 600);
        if (req.headers['content-type']?.split(';')[0] !== 'multipart/form-data') throw new HttpError(415, 'Formato de formulário inválido.');
        const file = (await uploadForm(req, maxGifBytes + 4096, photoTooLarge)).get('photo') as File | string | null;
        if (!file || typeof file === 'string' || !file.size) return await renderProfile({ photo: { error: 'Escolha uma imagem.' } }, 400);
        try {
          if (!await savePhoto(db, viewer.id, token, preparePhoto(Buffer.from(await file.arrayBuffer())))) throw new HttpError(403, 'Sessão inválida.');
        } catch (error) {
          if (error instanceof InvalidImage) return await renderProfile({ photo: { error: error.message } }, error.status);
          throw error;
        }
        return redirect(res, '/profile?photo=saved#foto');
      }
      if (method === 'POST' && path === '/profile/photo/remove') {
        limitForm('profile', viewer.id);
        await form(req);
        if (!await removePhoto(db, viewer.id, token)) throw new HttpError(403, 'Sessão inválida.');
        return redirect(res, '/profile?photo=removed#foto');
      }
      if (path === '/profile') {
        if (method === 'POST') {
          const fields = await form(req);
          try {
            if (!await editProfile(db, viewer.id, token, (fields.get('username') ?? '').trim(),
              (fields.get('name') ?? '').trim(), fields.has('visible'), fields.has('feed_people'))) throw new HttpError(400, 'Revise o apelido, o usuário e a sessão.');
          } catch (error) {
            if (isUniqueViolation(error)) throw new HttpError(409, 'Usuário indisponível.');
            throw error;
          }
          return redirect(res, '/profile');
        }
        if (method === 'GET') {
          const q = url.searchParams.get('q')?.trim();
          if (q) limitForm('profile', viewer.id);
          const found = q ? await findProfile(db, q, url.searchParams.get('by') === 'code') ?? null : undefined;
          const id = found ? (await db.query<{ id: string }>('SELECT id FROM account WHERE username=$1', [found.username])).rows[0]?.id : undefined;
          const change = url.searchParams.get('photo');
          return await renderProfile({
            photo: { notice: change === 'saved' ? 'Foto salva.' : change === 'removed' ? 'Foto removida.' : undefined }, saved: url.searchParams.has('status')
          }, 200, found && { ...found, id });
        }
      }

      if (path === '/feed' || path.startsWith('/feed/')) {
        // Links antigos com ?page= abrem a primeira página, com os mesmos filtros.
        const cursor = readCursor(url.searchParams, validFeedCursor);
        if (cursor === null) throw new HttpError(400, 'Cursor inválido.');
        const filter = {
          query: (url.searchParams.get('q') ?? '').replaceAll('\0', '').slice(0, 120),
          category: (url.searchParams.get('category') ?? '').replaceAll('\0', '').slice(0, 60),
          favorite: url.searchParams.get('favorites') === '1',
          cursor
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
          try {
            const { source, format, xml } = await feedImportForm(req);
            if (source && !uuid.test(source)) throw new HttpError(404, 'Fonte indisponível.');
            const parse = format === 'atom' ? parseAtom : parseRss;
            const count = await importFeed(db, viewer.id, parse(xml), source);
            if (count === null) throw new HttpError(404, 'Fonte indisponível.');
            return await showFeed(`${count} novas publicações importadas.`);
          } catch (error) {
            if (error instanceof ResourceLimit) {
              if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
              return await showFeed(error.message, error.status);
            }
            if (error instanceof HttpError && error.status === 413) return await showFeed(error.message, 413);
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
          const created = await createFeedSource(db, viewer.id, name, category).catch(error => {
            if (error instanceof ResourceLimit) return error;
            throw error;
          });
          if (created instanceof ResourceLimit) return await showFeed(created.message, created.status);
          if (!created) return await showFeed('Já existe uma fonte com esse nome.', 409);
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
          limit(rate.toggle, viewer.id, 'Muitas ações seguidas. Aguarde um pouco.');
          if (!entry || entry.length > 2048 || entry.includes('\0') || !['0', '1'].includes(favorite ?? '') ||
              !await setFeedFavorite(db, viewer.id, entry, favorite === '1')) {
            throw new HttpError(404, 'Publicação indisponível.');
          }
          return redirect(res, '/feed');
        }
      }

      if (path === '/posts' || path.startsWith('/posts/')) {
        const fail = (error: unknown) => {
          if (error instanceof PostError) throw new HttpError(error.status, error.message, error.retryAfter);
          throw error;
        };
        const moderator = isModerator(viewer.id);
        const suspended = await suspensionOf(db, viewer.id);
        // Volta só para páginas do próprio Feed, nunca para endereço externo.
        const back = (fallback: string) => {
          try {
            const target = new URL(req.headers.referer ?? '', origin);
            return target.origin === origin && /^\/posts(?:[/?]|$)/.test(target.pathname + target.search)
              ? target.pathname + target.search : fallback;
          } catch { return fallback; }
        };
        // No app desktop não há navegador externo: os endereços ficam como texto.
        const view = (tab: ReturnType<typeof parseTab>, result: Awaited<ReturnType<typeof listPosts>>, message = '', error = false,
          composer?: { topic: string; body: string; language: string; code: string; kind: string }, status = 200) =>
          html(postsPage(viewer.id, moderator, tab, tab === 'topicos' ? (url.searchParams.get('topic') ?? '') : '', result, suspended, message, error,
            composer, !desktopKey, invite), status);
        const invite = method === 'GET' && path === '/posts' && await feedPeopleUndecided(db, viewer.id);
        const maskedNote = url.searchParams.has('masked') ? ' Trechos que pareciam segredo ou dado pessoal foram mascarados.' : '';
        if (path === '/posts/events' && method === 'GET') {
          const inbox = url.searchParams.get('inbox') === '1';
          const opened = await feedEvents.open(res, viewer.id, token, inbox ? '' : url.searchParams.get('post') ?? '',
            inbox ? '0' : String(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? ''), inbox);
          if (opened === 'cursor') throw new HttpError(400, 'Cursor inválido.');
          if (opened === 'busy') throw new HttpError(429, 'Muitas abas do Feed abertas. Feche uma e tente de novo.', 30);
          if (opened === 'denied') throw new HttpError(404, 'Publicação indisponível.');
          return;
        }
        const imageMatch = method === 'GET' ? path.match(/^\/posts\/images\/([0-9a-f-]{36})$/) : null;
        if (imageMatch) {
          const found = await visibleImage(db, viewer.id, imageMatch[1]);
          const data = found && await readImage(db, imageMatch[1]);
          if (!found || !data) throw new HttpError(404, 'Imagem indisponível.');
          // Tipo decidido no envio pelos bytes; CSP própria: mesmo aberto direto, o arquivo não executa nada.
          res.writeHead(200, {
            'Content-Type': found.mime, 'Content-Length': String(data.length), 'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
            'Content-Disposition': `inline; filename="print.${found.mime.slice(6)}"`
          }).end(data);
          return;
        }
        if (path === '/posts') {
          if (method === 'GET') {
            const tab = parseTab(url.searchParams.get('tab'));
            return view(tab, await listPosts(db, viewer.id, tab, url.searchParams.get('topic') ?? '', url.searchParams.get('before') ?? ''),
              url.searchParams.has('published') ? 'Publicado.' + maskedNote : '');
          }
          if (method === 'POST') {
            const multipart = req.headers['content-type']?.split(';')[0] === 'multipart/form-data';
            if (multipart && !uploadLimit.take(viewer.id)) throw new HttpError(429, 'Muitos envios seguidos. Aguarde alguns minutos.', 600);
            const fields = multipart ? await uploadForm(req) : await form(req, 131_072);
            const field = (name: string) => { const value = fields.get(name); return typeof value === 'string' ? value : ''; };
            const composer = { topic: field('topic'), body: field('body'), language: field('language'), code: field('code'), kind: field('kind') };
            try {
              const file = multipart ? fields.get('image') as File | string | null : null;
              // Campo de arquivo vazio chega com tamanho zero.
              const image = file && typeof file !== 'string' && file.size ? sanitizeImage(Buffer.from(await file.arrayBuffer())) : undefined;
              await createPost(db, viewer.id, token, composer, image);
              return redirect(res, `/posts?published=1${masksSomething(composer.body, composer.code) ? '&masked=1' : ''}`);
            } catch (error) {
              if (error instanceof InvalidImage) return view('recentes', await listPosts(db, viewer.id, 'recentes'), error.message, true, composer, error.status);
              if (!(error instanceof PostError) || error.status === 429) return fail(error);
              return view('recentes', await listPosts(db, viewer.id, 'recentes'), error.message, true, composer, error.status);
            }
          }
        }
        if (method === 'GET' && path === '/posts/saved') {
          return view('salvos', await listPosts(db, viewer.id, 'salvos', '', url.searchParams.get('before') ?? ''));
        }
        const profileMatch = method === 'GET' ? path.match(/^\/posts\/u\/([a-z][a-z0-9_-]{2,29})$/) : null;
        if (profileMatch) {
          const profile = await getDevProfile(db, viewer.id, profileMatch[1]);
          if (!profile) throw new HttpError(404, 'Perfil indisponível.');
          return html(devProfilePage(viewer.id, moderator, profile, await listAuthorPosts(db, viewer.id, profile.account_id, url.searchParams.get('before') ?? ''),
            url.searchParams.has('reported') ? 'Denúncia enviada à moderação.' : '',
            statusLine((await visibleStatuses(db, viewer.id, [profile.account_id])).get(profile.account_id))));
        }
        if (path === '/posts/profile') {
          const { rows: [me] } = await db.query<{ username: string }>('SELECT username FROM account WHERE id=$1', [viewer.id]);
          const mine = async () => (await db.query<{ headline: string; bio: string; languages: string[] }>(
            'SELECT headline, bio, languages FROM dev_profile WHERE account_id=$1', [viewer.id])).rows[0] ?? { headline: '', bio: '', languages: [] };
          if (method === 'GET') return html(editDevProfilePage(moderator, me.username, await mine(),
            url.searchParams.has('appealed') ? 'Recurso enviado à moderação.' : url.searchParams.has('saved') ? 'Perfil salvo.' : '', false, await listNotices(db, viewer.id)));
          if (method === 'POST') {
            limitForm('devprofile', viewer.id);
            const fields = await form(req);
            const value = { headline: fields.get('headline') ?? '', bio: fields.get('bio') ?? '', languages: fields.getAll('language') };
            try {
              await saveDevProfile(db, viewer.id, token, value);
              return redirect(res, '/posts/profile?saved=1');
            } catch (error) {
              if (!(error instanceof PostError) || error.status !== 400) return fail(error);
              return html(editDevProfilePage(moderator, me.username, value, error.message, true, await listNotices(db, viewer.id)), 400);
            }
          }
        }
        const myUsername = async () => (await db.query<{ username: string }>('SELECT username FROM account WHERE id=$1', [viewer.id])).rows[0].username;
        const people = async (message = '', error = false, status = 200) =>
          html(peoplePage(moderator, await listFollowing(db, viewer.id), await myUsername(), message, error), status);
        if (path === '/posts/people' && method === 'GET') return people();
        if (path === '/posts/blocked' && method === 'GET') return html(blockedPage(moderator, await listBlocked(db, viewer.id),
          url.searchParams.has('done') ? 'Pessoa bloqueada.' : ''));
        if (path === '/posts/notifications' && method === 'GET') {
          return html(noticesPage(moderator, await listNotifications(db, viewer.id, url.searchParams.get('before') ?? '')));
        }
        const connections = method === 'GET' ? path.match(/^\/posts\/u\/([a-z][a-z0-9_-]{2,29})\/(followers|following)$/) : null;
        if (connections) {
          const profile = await getDevProfile(db, viewer.id, connections[1]);
          if (!profile) throw new HttpError(404, 'Perfil indisponível.');
          const side = connections[2] as 'followers' | 'following';
          return html(connectionsPage(moderator, profile, side,
            await listConnections(db, viewer.id, profile.account_id, side, url.searchParams.get('before') ?? '')));
        }
        if (path === '/posts/search' && method === 'GET') {
          const type = url.searchParams.get('type') === 'people' ? 'people' as const : 'posts' as const;
          const query = { type, q: url.searchParams.get('q') ?? '', topic: url.searchParams.get('topic') ?? '', kind: url.searchParams.get('kind') ?? '' };
          const before = url.searchParams.get('before') ?? '';
          const show = (result: Parameters<typeof feedSearchPage>[3], message = '', status = 200) =>
            html(feedSearchPage(viewer.id, moderator, query, result, message, !desktopKey), status);
          // Sem termo, as publicações ainda podem ser filtradas por tópico ou tipo.
          const filtered = type === 'posts' && !query.q.trim() && (query.topic || query.kind);
          if (!query.q.trim() && !filtered) return show(null);
          const cleaned = filtered ? { term: '' } : cleanTerm(query.q);
          if ('error' in cleaned) return show(null, cleaned.error, 400);
          if (!feedSearchLimit.take(viewer.id)) throw new HttpError(429, 'Muitas buscas. Aguarde um minuto e tente de novo.', 60);
          try {
            if (type === 'people') return show({ type, ...await searchPeople(db, viewer.id, cleaned.term, before) });
            return show({ type, ...await searchPosts(db, viewer.id, { term: cleaned.term, topic: query.topic, kind: query.kind }, before) });
          } catch (error) {
            if (error instanceof SearchTimeout) return show(null, 'A busca demorou demais. Use um termo mais específico.', 503);
            throw error;
          }
        }
        if (path === '/posts/moderation' && method === 'GET') {
          const queue = await postQueue(db, viewer.id, token);
          if (!queue) throw new HttpError(404, 'Página indisponível.');
          return html(postModerationPage(queue, url.searchParams.has('decided') ? 'Decisão registrada.' : '', false, await profileQueue(db, viewer.id, token) ?? [], await appealQueue(db, viewer.id, token) ?? []));
        }
        if (method === 'POST') {
          const fields = await form(req, 131_072);
          if (path === '/posts/discovery') {
            const choice = fields.get('choice');
            if (choice !== 'on' && choice !== 'dismiss') throw new HttpError(400, 'Escolha inválida.');
            const saved = choice === 'on' ? await setPreference(db, viewer.id, token, 'feed_people', true) : await declineFeedPeople(db, viewer.id, token);
            if (!saved) throw new HttpError(403, 'Sessão inválida.');
            return redirect(res, '/posts');
          }
          if (path === '/posts/notifications/read') {
            if (!await markNoticesRead(db, viewer.id, token, fields.get('id') ?? '')) throw new HttpError(404, 'Aviso indisponível.');
            return redirect(res, '/posts/notifications');
          }
          if (path === '/posts/block') {
            const action = fields.get('action');
            if (action !== 'block' && action !== 'unblock') throw new HttpError(400, 'Ação inválida.');
            limitForm('feedblock', viewer.id);
            await setFeedBlock(db, viewer.id, token, fields.get('account') ?? '', action === 'block').catch(fail);
            const to = /^\/posts(?:\/people)?$/.test(fields.get('back') ?? '') ? fields.get('back')! : '/posts/blocked';
            return redirect(res, action === 'block' && to === '/posts/blocked' ? to + '?done=1' : to);
          }
          if (path === '/posts/follow') {
            const account = fields.get('account') ?? undefined;
            const action = fields.get('action');
            if (action !== 'follow' && action !== 'unfollow') throw new HttpError(400, 'Ação inválida.');
            limit(rate.toggle, viewer.id, 'Muitas ações seguidas. Aguarde um pouco.');
            const destination = /^\/posts(?:\/\d{1,18}|\/people|\/u\/[a-z][a-z0-9_-]{2,29})?$/.test(fields.get('back') ?? '') ? fields.get('back')! : back('/posts');
            try {
              await setFollow(db, viewer.id, token, { id: account, who: fields.get('who') ?? '' }, action === 'follow');
            } catch (error) {
              if (!(error instanceof PostError) || account !== undefined) return fail(error);
              return people(error.message, true, error.status);
            }
            return redirect(res, destination);
          }
          const profileReport = path.match(/^\/posts\/u\/([a-z][a-z0-9_-]{2,29})\/report$/);
          if (profileReport) {
            limitForm('profilereport', viewer.id);
            await reportProfile(db, viewer.id, token, profileReport[1], fields.get('reason') ?? '').catch(fail);
            return redirect(res, `/posts/u/${profileReport[1]}?reported=1`);
          }
          const appeal = path.match(/^\/posts\/profile\/notices\/([0-9a-f-]{36})\/appeal$/);
          if (appeal) {
            limitForm('profileappeal', viewer.id);
            await appealNotice(db, viewer.id, token, appeal[1], fields.get('text') ?? '').catch(fail);
            return redirect(res, '/posts/profile?appealed=1');
          }
          const appealDecision = path.match(/^\/posts\/moderation\/appeal\/([0-9a-f-]{36})$/);
          if (appealDecision) {
            const choice = fields.get('decision') ?? '';
            if (!(appealDecisions as readonly string[]).includes(choice)) throw new HttpError(400, 'Decisão inválida.');
            await decideAppeal(db, viewer.id, token, appealDecision[1], choice).catch(fail);
            return redirect(res, '/posts/moderation?decided=1');
          }
          const profileDecision = path.match(/^\/posts\/moderation\/profile\/([0-9a-f-]{36})$/);
          if (profileDecision) {
            const choice = fields.get('decision') ?? '';
            if (!(profileDecisions as readonly string[]).includes(choice)) throw new HttpError(400, 'Decisão inválida.');
            await decideProfileReport(db, viewer.id, token, profileDecision[1], choice, Number(fields.get('hours') ?? 0)).catch(fail);
            return redirect(res, '/posts/moderation?decided=1');
          }
          const decision = path.match(/^\/posts\/moderation\/([0-9a-f-]{36})$/);
          if (decision) {
            const choice = fields.get('decision') ?? '';
            if (!(postDecisions as readonly string[]).includes(choice)) throw new HttpError(400, 'Decisão inválida.');
            await decidePostReport(db, viewer.id, token, decision[1], choice, Number(fields.get('hours') ?? 0)).catch(fail);
            return redirect(res, '/posts/moderation?decided=1');
          }
          const commentAction = path.match(/^\/posts\/comments\/(\d{1,18})\/(edit|report)$/);
          if (commentAction) {
            const [, comment, verb] = commentAction;
            if (verb === 'edit') {
              const owner = await editComment(db, viewer.id, token, comment, fields.get('body') ?? '').catch(fail);
              return redirect(res, `/posts/${owner}?edited=1${masksSomething(fields.get('body') ?? '') ? '&masked=1' : ''}`);
            }
            const post = await reportComment(db, viewer.id, token, comment, fields.get('reason') ?? '').catch(fail);
            return redirect(res, `/posts/${post}?reported=1`);
          }
          const commentRemoval = path.match(/^\/posts\/comments\/(\d{1,18})\/remove$/);
          if (commentRemoval) {
            const owner = await removeComment(db, viewer.id, token, commentRemoval[1]).catch(fail);
            return redirect(res, `/posts/${owner}`);
          }
          const action = path.match(/^\/posts\/(\d{1,18})\/(like|unlike|save|unsave|report|remove|comments|react|edit)$/);
          if (!action) throw new HttpError(404, 'Página indisponível.');
          const [, id, verb] = action;
          if (/^(?:un)?(?:like|save)$/.test(verb)) limit(rate.toggle, viewer.id, 'Muitas ações seguidas. Aguarde um pouco.');
          if (verb === 'like' || verb === 'unlike') await setLike(db, viewer.id, token, id, verb === 'like').catch(fail);
          else if (verb === 'save' || verb === 'unsave') await setSave(db, viewer.id, token, id, verb === 'save').catch(fail);
          else if (verb === 'react') {
            if (!reactLimit.take(viewer.id)) throw new HttpError(429, 'Muitas reações seguidas. Aguarde um minuto.', 60);
            await setReaction(db, viewer.id, token, id, fields.get('code') ?? '').catch(fail);
          } else if (verb === 'edit') {
            await editPost(db, viewer.id, token, id, { topic: fields.get('topic') ?? '', body: fields.get('body') ?? '',
              language: fields.get('language') ?? '', code: fields.get('code') ?? '', kind: fields.get('kind') ?? '',
              removeImage: fields.get('remove_image') === '1' }).catch(fail);
            return redirect(res, `/posts/${id}?edited=1${masksSomething(fields.get('body') ?? '', fields.get('code') ?? '') ? '&masked=1' : ''}`);
          }
          else if (verb === 'report') {
            await reportPost(db, viewer.id, token, id, fields.get('reason') ?? '').catch(fail);
            return redirect(res, `/posts/${id}?reported=1`);
          } else if (verb === 'remove') {
            await removePost(db, viewer.id, token, id).catch(fail);
            return redirect(res, '/posts');
          } else {
            try {
              await addComment(db, viewer.id, token, id, fields.get('body') ?? '', fields.get('parent') ?? undefined);
            } catch (error) {
              if (!(error instanceof PostError) || error.status !== 400) return fail(error);
              const found = await getPost(db, viewer.id, id);
              if (!found) return fail(error);
              return html(postPage(viewer.id, moderator, found.post, found.comments, suspended, error.message, true), 400);
            }
            return redirect(res, `/posts/${id}${masksSomething(fields.get('body') ?? '') ? '?masked=1' : ''}#comentarios`);
          }
          return redirect(res, back(`/posts/${id}`));
        }
        const single = method === 'GET' ? path.match(/^\/posts\/(\d{1,18})$/) : null;
        const found = single && await getPost(db, viewer.id, single[1]);
        if (!found) throw new HttpError(404, 'Publicação indisponível.');
        const note = url.searchParams.has('reported') ? 'Denúncia enviada. Quem denuncia não é exibido.'
          : url.searchParams.has('edited') ? 'Edição salva.' + maskedNote : maskedNote.trim();
        return html(postPage(viewer.id, moderator, found.post, found.comments, suspended, note, false, !desktopKey));
      }

      if (path === '/skills' || path.startsWith('/skills/')) {
        const fail = (error: unknown) => {
          if (error instanceof SkillError) throw new HttpError(error.status, error.message, error.retryAfter);
          throw error;
        };
        const moderator = isModerator(viewer.id);
        const skillBody = 800_000;
        const text = (res: ServerResponse, body: string, name: string) => res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'X-Content-Type-Options': 'nosniff'
        }).end(body);
        if (path === '/skills' && method === 'GET') {
          const options = { query: url.searchParams.get('q') ?? '', tool: url.searchParams.get('tool') ?? '', mine: url.searchParams.has('mine') };
          return html(skillCatalogPage(moderator, await listCatalog(db, viewer.id, options), options));
        }
        if (path === '/skills/new' && method === 'GET') return html(newSkillPage(moderator));
        if (path === '/skills' && method === 'POST') {
          const draft = draftOf(await strictForm(req, skillBody));
          try {
            const id = await createSkill(db, viewer.id, token, { files: draft.files, license: draft.license, targets: draft.targets, visibility: draft.visibility });
            return redirect(res, `/skills/${id}`);
          } catch (error) {
            if (!(error instanceof SkillError) || error.status === 429 || error.status === 403) return fail(error);
            return html(newSkillPage(moderator, draft, error.message, true), error.status);
          }
        }
        if (path === '/skills/moderation' && method === 'GET') {
          const reports = await skillReports(db, viewer.id, token);
          if (!reports) throw new HttpError(404, 'Página indisponível.');
          return html(skillModerationPage(reports, url.searchParams.has('decided') ? 'Decisão registrada.' : ''));
        }
        const decision = method === 'POST' ? path.match(/^\/skills\/moderation\/([0-9a-f-]{36})$/) : null;
        if (decision) {
          const fields = await form(req);
          await decideSkillReport(db, viewer.id, token, decision[1], fields.get('decision') ?? '').catch(fail);
          return redirect(res, '/skills/moderation?decided=1');
        }
        const match = path.match(/^\/skills\/([0-9a-f-]{36})(?:\/(versions|visibility|remove|report|diff|v\/(\d{1,6})(?:\/(manifest\.json)|\/raw\/(.+))?))?$/);
        if (!match) throw new HttpError(404, 'Página indisponível.');
        const [, id, part, versionNumber, manifest, rawPath] = match;
        if (method === 'POST') {
          if (part === 'versions') {
            const draft = draftOf(await strictForm(req, skillBody));
            try {
              await addVersion(db, viewer.id, token, id, { files: draft.files, license: draft.license, targets: draft.targets });
              return redirect(res, `/skills/${id}?published=1`);
            } catch (error) {
              if (!(error instanceof SkillError) || error.status === 429 || error.status === 403 || error.status === 404) return fail(error);
              const found = await getSkill(db, viewer.id, id);
              if (!found) return fail(error);
              return html(skillPage(viewer.id, moderator, found.skill, found.versions, undefined, draft, error.message, true), error.status);
            }
          }
          const fields = await form(req);
          if (part === 'visibility') await setSkillVisibility(db, viewer.id, token, id, fields.get('visibility') ?? '').catch(fail);
          else if (part === 'remove') {
            await removeSkill(db, viewer.id, token, id).catch(fail);
            return redirect(res, '/skills');
          } else if (part === 'report') {
            await reportSkill(db, viewer.id, token, id, fields.get('reason') ?? '').catch(fail);
            return redirect(res, `/skills/${id}?reported=1`);
          } else throw new HttpError(404, 'Página indisponível.');
          return redirect(res, `/skills/${id}`);
        }
        if (method !== 'GET') throw new HttpError(404, 'Página indisponível.');
        if (part === 'diff') {
          const from = url.searchParams.get('from') ?? '';
          const to = url.searchParams.get('to') ?? '';
          const [older, newer] = await Promise.all([getVersion(db, viewer.id, id, from), getVersion(db, viewer.id, id, to)]);
          if (!older || !newer) throw new HttpError(404, 'Versão indisponível.');
          return html(diffPage(moderator, newer.skill, older.version, newer.version, diffVersions(older.files, newer.files)));
        }
        if (versionNumber) {
          const detail = await getVersion(db, viewer.id, id, versionNumber);
          if (!detail) throw new HttpError(404, 'Versão indisponível.');
          if (manifest) return text(res, manifestOf(detail), 'manifest.json');
          if (rawPath !== undefined) {
            let wanted: string;
            try { wanted = rawPath.split('/').map(decodeURIComponent).join('/'); } catch { throw new HttpError(404, 'Arquivo indisponível.'); }
            const file = detail.files.find(item => item.path === wanted);
            if (!file) throw new HttpError(404, 'Arquivo indisponível.');
            // Bytes idênticos aos enviados; sempre download, nunca interpretado pelo navegador.
            return text(res, file.content, file.path.split('/').pop()!);
          }
          return html(versionPage(moderator, detail));
        }
        const found = await getSkill(db, viewer.id, id);
        if (!found) throw new HttpError(404, 'Skill indisponível.');
        const latest = await getVersion(db, viewer.id, id, String(found.skill.latest_version));
        let draft: SkillDraft | undefined;
        if (found.skill.owner_id === viewer.id && latest) {
          draft = { license: latest.license, targets: latest.targets, visibility: found.skill.visibility, files: latest.files.map(file => ({ path: file.path, content: file.content })) };
        }
        return html(skillPage(viewer.id, moderator, found.skill, found.versions, latest, draft,
          url.searchParams.has('published') ? 'Versão publicada.' : url.searchParams.has('reported') ? 'Denúncia enviada. Quem denuncia não é exibido.' : ''));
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
          const cursor = readCursor(url.searchParams, (name, id) => name.length <= 200 && uuid.test(id));
          if (cursor === null) throw new HttpError(400, 'Cursor inválido.');
          const filter = {
            q: (url.searchParams.get('q') ?? '').replaceAll('\0', '').trim().slice(0, 80),
            topic: (url.searchParams.get('topic') ?? '').replaceAll('\0', '').trim().slice(0, 40),
            language: (url.searchParams.get('language') ?? '').replaceAll('\0', '').trim().slice(0, 40),
            locale: (url.searchParams.get('locale') ?? '').replaceAll('\0', '').trim().slice(0, 40),
            cursor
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
            const replyTarget = fields.get('reply') ?? undefined;
            if ([message, account, replyTarget].filter(item => item !== undefined).length !== 1 || (account !== undefined && !uuid.test(account))) {
              throw new HttpError(400, 'Denúncia inválida.');
            }
            await reportCommunity(db, viewer.id, token, id, { message, account, reply: replyTarget }, fields.get('reason') ?? '').catch(fail);
            return redirect(res, base + '?reported=1');
          }
          const decision = rest.match(/^reports\/([0-9a-f-]{36})\/decision$/);
          if (decision) {
            const choice = fields.get('decision') ?? '';
            if (!uuid.test(decision[1]) || !(reportDecisions as readonly string[]).includes(choice)) throw new HttpError(400, 'Decisão inválida.');
            await decideReport(db, viewer.id, token, id, decision[1], choice as ReportDecision, Number(fields.get('minutes') ?? 0)).catch(fail);
            return redirect(res, `${base}/moderation`);
          }
          if (rest === 'reactions') {
            // Reagir exige ser membro ativo e não silenciado (conferido no banco). A resposta é a mesma para "não existe", "removida",
            // "pessoa bloqueada" e "sem acesso". O limite por conta é em memória; o banco ainda serializa por conta.
            const kind = fields.get('kind');
            const target = fields.get('id') ?? '';
            const code = fields.get('code');
            if ((kind !== 'message' && kind !== 'reply') || !/^\d{1,18}$/.test(target) || !isReactionCode(code)) throw new HttpError(404, 'Mensagem indisponível.');
            if (!reactLimit.take(viewer.id)) throw new HttpError(429, 'Muitas reações em pouco tempo. Aguarde um minuto.', 60);
            const result = await toggleCommunityReaction(db, viewer.id, token, id, kind, target, code).catch(fail);
            if ((req.headers.accept ?? '').includes('application/json')) {
              res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ reactions: result.reactions }));
              return;
            }
            return redirect(res, kind === 'message'
              ? `${base}/rooms/${result.room}${await olderParam(db, 'community', result.room, target, '?')}#m-${target}`
              : `${base}/rooms/${result.room}/threads/${result.message}${await olderParam(db, 'reply', result.message!, target, '?')}#r-${target}`);
          }
          const removal = rest.match(/^messages\/(\d{1,18})\/remove$/);
          if (removal) {
            await removeMessage(db, viewer.id, token, id, removal[1]).catch(fail);
            return redirect(res, base);
          }
          const typing = rest.match(/^rooms\/([0-9a-f-]{36})\/typing$/);
          if (typing) {
            // Aviso efêmero: só leitura, sem tabelas de workspace. A taxa por conta vale também aqui.
            const wait = liveHub(db).presence.budget(viewer.id);
            if (wait) throw new HttpError(429, 'Muitos avisos de digitação.', wait);
            if (!await canTypeInCommunity(db, viewer.id, token, id, typing[1])) throw new HttpError(404, 'Sala indisponível.');
            liveHub(db).presence.typing('c:' + id, 'community', typing[1], viewer.id);
            res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
            return;
          }
          const pinning = rest.match(/^rooms\/([0-9a-f-]{36})\/pins$/);
          if (pinning) {
            const message = fields.get('message') ?? '';
            const pin = fields.get('pin');
            if (pin !== '0' && pin !== '1') throw new HttpError(400, 'Ação inválida.');
            limit(rate.pin, viewer.id, 'Muitas fixações seguidas. Aguarde um pouco.');
            try {
              await setCommunityPin(db, viewer.id, token, id, pinning[1], message, pin === '1');
            } catch (error) {
              if (!(error instanceof CommunityError) || error.status === 404) return fail(error);
              const messages = await history(db, viewer.id, id, pinning[1]);
              const rooms = await listRooms(db, id);
              const room = rooms.find(item => item.id === pinning[1]);
              if (!messages || !room) return fail(error);
              return html(roomPage(viewer, community, membership, rooms, room, messages, await replyCounts(db, messages.map(item => item.id)),
                await listCommunityPins(db, room.id, viewer.id), await myReports(db, viewer.id, id), error.message, true), error.status);
            }
            return redirect(res, `${base}/rooms/${pinning[1]}${await olderParam(db, 'community', pinning[1], message, '?')}#m-${message}`);
          }
          const threadTyping = rest.match(/^rooms\/([0-9a-f-]{36})\/threads\/(\d{1,18})\/typing$/);
          if (threadTyping) {
            const wait = liveHub(db).presence.budget(viewer.id);
            if (wait) throw new HttpError(429, 'Muitos avisos de digitação.', wait);
            if (!await canTypeInThread(db, viewer.id, token, id, threadTyping[1], threadTyping[2])) throw new HttpError(404, 'Fio indisponível.');
            liveHub(db).presence.typing('c:' + id, 'cthread', threadTyping[1], viewer.id, Date.now(), threadTyping[2]);
            res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
            return;
          }
          const replyChange = rest.match(/^replies\/(\d{1,18})\/(edit|remove)$/);
          if (replyChange) {
            const wait = rate.change.wait(viewer.id);
            if (wait) return tooFast(wait, fields, `${base}`);
            const home = replyChange[2] === 'edit'
              ? await editReply(db, viewer.id, token, id, replyChange[1], fields.get('body') ?? '').catch(fail)
              : await removeReply(db, viewer.id, token, id, replyChange[1]).catch(fail);
            return redirect(res, `${base}/rooms/${home.room}/threads/${home.message}${await olderParam(db, 'reply', home.message, replyChange[1], '?')}#r-${replyChange[1]}`);
          }
          const reply = rest.match(/^rooms\/([0-9a-f-]{36})\/threads\/(\d{1,18})\/replies$/);
          if (reply) {
            try {
              await createReply(db, viewer.id, token, id, reply[1], reply[2], fields.get('body') ?? '');
              return redirect(res, `${base}/rooms/${reply[1]}/threads/${reply[2]}#composer`);
            } catch (error) {
              if (!(error instanceof CommunityError) || error.status === 404) return fail(error);
              if (error.status === 429) return tooFast(error.retryAfter ?? 60, fields, `${base}/rooms/${reply[1]}/threads/${reply[2]}`);
              const root = await threadRoot(db, viewer.id, id, reply[1], reply[2]);
              const rooms = await listRooms(db, id);
              const room = rooms.find(item => item.id === reply[1]);
              if (!root || !room) return fail(error);
              if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
              return html(communityThreadPage(viewer, community, membership, rooms, room, root, await listReplies(db, viewer.id, reply[2]),
                await myReports(db, viewer.id, id), error.message, true), error.status);
            }
          }
          const send = rest.match(/^rooms\/([0-9a-f-]{36})\/messages$/);
          if (send) {
            try {
              await sendCommunityMessage(db, viewer.id, token, id, send[1], fields.get('body') ?? '');
              return redirect(res, `${base}/rooms/${send[1]}#composer`);
            } catch (error) {
              if (!(error instanceof CommunityError) || error.status === 404) return fail(error);
              if (error.status === 429) return tooFast(error.retryAfter ?? 60, fields, `${base}/rooms/${send[1]}`);
              const messages = await history(db, viewer.id, id, send[1]);
              const room = (await listRooms(db, id)).find(item => item.id === send[1]);
              if (!messages || !room) return fail(error);
              if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
              return html(roomPage(viewer, community, membership, await listRooms(db, id), room, messages, await replyCounts(db, messages.map(item => item.id)), await listCommunityPins(db, send[1], viewer.id),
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
        const before = url.searchParams.get('before');
        if (before !== null && !validCursor(before)) throw new HttpError(400, 'Cursor inválido.');
        const threadMatch = rest.match(/^rooms\/([0-9a-f-]{36})\/threads\/(\d{1,18})(\/events)?$/);
        if (threadMatch) {
          const room = (await listRooms(db, id)).find(item => item.id === threadMatch[1]);
          const root = room && await threadRoot(db, viewer.id, id, room.id, threadMatch[2]);
          if (!room || !root) throw new HttpError(404, 'Fio indisponível.');
          if (threadMatch[3]) {
            const after = url.searchParams.get('after') ?? req.headers['last-event-id']?.toString() ?? '0';
            if (!validCursor(after)) throw new HttpError(400, 'Cursor inválido.');
            reserveMessageStream(viewer.id, res);
            if (!await communityStream(res, viewer.id, token, id, room.id, after, root.id)) throw new HttpError(404, 'Fio indisponível.');
            return;
          }
          const page = await replyPage(db, viewer.id, root.id, before);
          return html(communityThreadPage(viewer, community, membership, await listRooms(db, id), room, root, page.replies,
            await myReports(db, viewer.id, id), '', false, page.older, before !== null));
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
        const page = (await historyPage(db, viewer.id, id, roomId, before))!;
        const { messages } = page;
        return html(roomPage(viewer, community, membership, rooms, room, messages, await replyCounts(db, messages.map(item => item.id)), await listCommunityPins(db, roomId, viewer.id), await myReports(db, viewer.id, id),
          url.searchParams.has('reported') ? 'Denúncia registrada. Quem denunciou não é exibido.' : '', false, page.older, before !== null));
      }

      if (method === 'POST' && path === '/invites/accept') {
        const code = ((await form(req)).get('code') ?? '').trim();
        // Reserva a tentativa antes de consultar (vale em concorrência); o aceite devolve a marca.
        limit(rate.inviteFailure, viewer.id, 'Muitos códigos de convite recusados. Aguarde alguns minutos.');
        const workspace = /^[\w-]{43}$/.test(code) && await acceptInvite(db, viewer.id, token, code);
        if (!workspace) throw new HttpError(404, 'Convite indisponível.');
        rate.inviteFailure.refund(viewer.id);
        await log({ action: 'invite.accept', actor: viewer.id, targetKind: 'workspace', targetRef: workspace, workspace });
        return redirect(res, `/?workspace=${workspace}`);
      }

      const selectedWorkspace = url.searchParams.get('workspace');
      if (method === 'POST' && (path === '/workspaces/create' || path === '/workspaces/select')) {
        const fields = await form(req);
        const id = fields.get('workspace') ?? '';
        const create = path === '/workspaces/create';
        if (!create && !uuid.test(id)) throw new HttpError(404, 'Workspace indisponível.');
        const target = await selectWorkspace(db, viewer.id, token, create
          ? { create: fields.get('name') ?? '' } : { select: id }).catch(error => {
          if (error instanceof WorkspaceLimit) throw new HttpError(429, `Limite de ${maxOwnedWorkspaces} workspaces por conta.`);
          throw error;
        });
        if (!target) throw new HttpError(create ? 400 : 404, create ? 'Nome inválido.' : 'Workspace indisponível.');
        return redirect(res, '/?workspace=' + target);
      }
      const access = viewer.active;
      // Tela inicial escolhida em Configurações. Só vale para "/" puro: links com canal ou workspace ficam como estão.
      if (method === 'GET' && path === '/' && !url.searchParams.size) {
        const { rows: [prefs] } = await db.query<{ home_page: HomePage }>('SELECT home_page FROM account WHERE id=$1', [viewer.id]);
        if (prefs?.home_page === 'dashboard') return redirect(res, '/dashboard');
      }
      if (method === 'GET' && (path === '/workspaces' || (!access && path === '/' && !selectedWorkspace))) {
        return html(workspacesPage({ ...viewer, access: await listAccess(db, viewer.id) }));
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
      // Política do workspace: 2FA obrigatória. Quem ainda não ativou vê só o aviso (e pode sair do workspace); o dono nunca é bloqueado.
      if (access.blocked && !(method === 'POST' && path === '/workspaces/leave')) return html(twoFactorBlockedPage(access, revision), 403);
      if (method === 'GET' && (path === '/events' || path.endsWith('/events'))) {
        const conversation = url.searchParams.get('conversation') ?? '';
        if (path === '/direct/events' && !uuid.test(conversation)) throw new HttpError(404, 'Conversa indisponível.');
        if (!await bindStream(res, viewer, access, token, path === '/direct/events' ? conversation : undefined)) {
          throw new HttpError(404, 'Acesso indisponível.');
        }
      }
      if (method === 'POST' && path === '/workspaces/leave') {
        if (!await changeMember(db, workspaceId, accountId, token, accountId, 'leave')) {
          throw new HttpError(403, 'Não foi possível sair.');
        }
        await log({ action: 'member.leave', actor: accountId, targetKind: 'account', targetRef: accountId, workspace: workspaceId });
        return redirect(res, '/');
      }

      if (path === '/agent' || path.startsWith('/agent/')) {
        if (!permits(access.role, 'manage')) throw new HttpError(404, 'Página indisponível.');
        const location = `/agent?workspace=${workspaceId}`;
        if (method === 'GET' && path === '/agent/chats') {
          return jsonReply(res, 200, (await aiChats(accountId, workspaceId, phone)).map(({ id, state }) => ({ id, state })));
        }
        if (method === 'GET' && path === '/agent/limits/events') {
          const cursor = String(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? '');
          // O cursor é obrigatório e conferido a cada reconexão contra os avisos da própria conta.
          if (!/^\d{1,15}$/.test(cursor) || !await notices.cursorValid(accountId, Number(cursor), hashToken(token))) throw new HttpError(404, 'Avisos indisponíveis.');
          // Contagem separada: o fluxo de avisos nunca tira a vaga da resposta da IA em andamento.
          if (!virtualResponses.has(res)) {
            const current = noticeStreams.get(accountId) ?? 0;
            if (current >= 3) throw new HttpError(429, 'Limite de conexões atingido.');
            noticeStreams.set(accountId, current + 1);
            res.once('close', () => {
              const remaining = (noticeStreams.get(accountId) ?? 1) - 1;
              if (remaining) noticeStreams.set(accountId, remaining);
              else noticeStreams.delete(accountId);
            });
          }
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
          res.write('retry: 3000\n\n');
          liveHub(db).add({ kind: 'notices', res, tokenHash: hashToken(token), validatedAt: Date.now(), account: accountId, cursor: Number(cursor), unread: -1 });
          return;
        }
        if (path === '/agent/limits' || path === '/agent/read' || (method === 'GET' && path === '/agent')) {
          if (method === 'POST' && path === '/agent/read') {
            const fields = await form(req);
            const upto = fields.get('upto') ?? '0';
            if (!/^\d{1,15}$/.test(upto) || !await notices.read(accountId, hashToken(token), fields.get('id') ?? '', Number(upto))) {
              throw new HttpError(404, 'Aviso indisponível.');
            }
            return redirect(res, location + '&room=limits');
          }
          const alerts = await notices.list(accountId, hashToken(token));
          if (method === 'GET' && path === '/agent/limits') {
            return jsonReply(res, 200, alerts.map(({ id, unread, seq }) => ({ id, unread, seq })));
          }
          if (path !== '/agent') throw new HttpError(404, 'Página indisponível.');
          const chats = await aiChats(accountId, workspaceId, phone);
          const room = url.searchParams.get('room');
          let job = await agents.forOwner(url.searchParams.get('session') ?? '', accountId, workspaceId);
          const asked = url.searchParams.get('chat');
          const [roomDevice, roomModel] = (room ?? '').split('|');
          const chat = room === 'limits' ? undefined
            : asked !== null ? chats.find(item => item.id === asked)
              : job ? chats.find(item => item.id === job!.chat)
                : room !== null ? chats.find(item => item.device_id === roomDevice && item.model === roomModel && item.state !== 'offline')
                  ?? chats.find(item => item.device_id === roomDevice && item.model === roomModel)
                  : chats.find(item => item.state !== 'offline' && item.state !== 'revoked') ?? chats[0];
          if (asked !== null && room !== 'limits' && !chat) throw new HttpError(404, 'Chat indisponível.');
          // A tentativa só aparece no chat a que pertence.
          if (job && (job.chat !== chat?.id || (phone && !phone.devices.includes(job.device)))) job = undefined;
          const hidden = !job || job.state === 'revoked' || job.state === 'interrupted';
          return html(agentPage({
            viewer, access, revision, chats, chat, alerts, limits: room === 'limits', desktop: Boolean(desktopKey),
            unread: alerts.filter(item => item.unread).length, account: noticeAccount(accountId),
            messages: chat?.retention_days ? await chatMessages(db, accountId, workspaceId, chat.id) : [],
            attempt: job && { id: job.id, state: job.state, expiresAt: job.expiresAt, sent: hidden ? undefined : agents.sentOf(job.id) },
            recent: chat ? (await agents.history(accountId, workspaceId)).filter(item => item.chat_id === chat.id) : [],
            masked: /^\d{1,3}$/.test(url.searchParams.get('masked') ?? '') ? Number(url.searchParams.get('masked')) : 0,
            blocked: url.searchParams.has('blocked'), saved: url.searchParams.get('saved') ?? undefined
          }));
        }
        if (method === 'POST' && path === '/agent/start') {
          const fields = await form(req);
          const json = req.headers.accept === 'application/json';
          const [id, model, extra] = (fields.get('selection') ?? '').split('|');
          const prompt = (fields.get('prompt') ?? '').trim();
          if (extra !== undefined || !uuid.test(id) || !model || !validLocalModel(model) ||
              !prompt || Buffer.byteLength(prompt) > 4096 ||
              !(await listDevices(db, workspaceId, accountId)).some(device => device.id === id && !device.revoked_at)) {
            throw new HttpError(400, 'Dispositivo, modelo ou solicitação indisponível.');
          }
          if (phone && !phone.devices.includes(id)) throw new HttpError(404, 'Este computador não está ligado a este aparelho.');
          // Enviado de dentro de um chat: o chat precisa ser do dono e a conexão anunciada agora precisa ser exatamente a dele.
          const chatId = fields.get('chat');
          const chat = chatId === null ? undefined : (await aiChats(accountId, workspaceId, phone)).find(item => item.id === chatId &&
              item.device_id === id && item.model === model && item.state !== 'offline' && item.state !== 'revoked');
          if (chatId !== null && !chat) throw new HttpError(409, 'Este chat não está online agora.');
          const denial = await deviceDenial(db, id, 'generate', model);
          if (denial) throw new HttpError(403, denial === 'workspace' ? 'A política de IA deste workspace não permite este uso. Fale com o dono do workspace.' : 'Este dispositivo está desativado ou não tem permissão para este modelo. Veja Integrações em Configurações.');
          // LGPD-102/103: credenciais bloqueiam o envio; dados pessoais são mascarados por padrão (só "enviar sem mascarar" deixa passar).
          const findings = scanText(prompt);
          if (hasSecret(findings)) {
            // Volta ao chat com o aviso (sem eco do texto) em vez de uma página de erro solta.
            if (json) return jsonReply(res, 422, { blocked: true });
            return redirect(res, `${location}&${chat ? `chat=${chat.id}` : `room=${encodeURIComponent(id + '|' + model)}`}&blocked=${labelsOf(findings, 'secret').length}`);
          }
          const personal = findings.filter(item => item.class === 'personal');
          const masked = personal.length > 0 && fields.get('unmasked') !== '1';
          const sent = masked ? maskPersonal(prompt, findings) : prompt;
          // O adaptador é o do chat (lido do banco), nunca um campo do formulário.
          const job = await agents.create(accountId, workspaceId, id, model, sent, hashToken(token), phone?.id, chat?.adapter);
          if (!job) throw new HttpError(409, 'Limite de sessões atingido ou dispositivo indisponível.');
          if (json) {
            const created = (await agents.forOwner(job, accountId, workspaceId))!;
            return jsonReply(res, 201, { session: job, sent, masked: masked ? personal.length : 0, expiresAt: created.expiresAt,
              events: `/agent/events?workspace=${workspaceId}&v=${revision}&chat=${created.chat}&session=${job}` });
          }
          return redirect(res, `${location}&session=${job}${masked ? `&masked=${personal.length}` : ''}`);
        }
        if (method === 'POST' && path === '/agent/cancel') {
          const fields = await form(req);
          const id = fields.get('id') ?? '';
          const chat = fields.get('chat');
          if (chat !== null && (await agents.forOwner(id, accountId, workspaceId))?.chat !== chat) throw new HttpError(404, 'Sessão indisponível.');
          if (phone && !phone.devices.includes((await agents.forOwner(id, accountId, workspaceId))?.device ?? '')) throw new HttpError(404, 'Sessão indisponível.');
          if (!await agents.cancel(id, accountId, workspaceId)) throw new HttpError(404, 'Sessão indisponível.');
          if (req.headers.accept === 'application/json') return jsonReply(res, 200, { ok: true });
          return redirect(res, `${location}&session=${id}`);
        }
        if (method === 'POST' && path === '/agent/history') {
          const fields = await form(req);
          const chat = fields.get('chat') ?? '';
          const days = fields.get('days') ?? '';
          if (!uuid.test(chat) || !/^(off|7|30|90)$/.test(days)) throw new HttpError(400, 'Preferência de histórico inválida.');
          if (phone && !(await aiChats(accountId, workspaceId, phone)).some(item => item.id === chat)) throw new HttpError(404, 'Chat indisponível.');
          if (!await setRetention(db, { account: accountId, workspace: workspaceId, tokenHash: hashToken(token) }, chat, days === 'off' ? null : Number(days))) {
            throw new HttpError(404, 'Chat indisponível.');
          }
          return redirect(res, `${location}&chat=${chat}&saved=1`);
        }
        if (method === 'GET' && path === '/agent/events') {
          const id = url.searchParams.get('session') ?? '';
          const cursor = req.headers['last-event-id'] ?? '0';
          const job = await agents.forOwner(id, accountId, workspaceId);
          const chat = url.searchParams.get('chat');
          // O cursor é conferido a cada reconexão: não pode passar do último evento desta tentativa, e o chat precisa ser o dela.
          if (!job || (phone && !phone.devices.includes(job.device)) || typeof cursor !== 'string' || !/^\d{1,4}$/.test(cursor) || Number(cursor) > job.events[job.events.length - 1].sequence ||
              (chat !== null && job.chat !== chat)) {
            throw new HttpError(404, 'Sessão indisponível.');
          }
          reserveMessageStream(accountId, res);
          const leave = agents.watch(id);
          res.once('close', leave);
          if (!await currentStream(res)) throw new HttpError(404, 'Sessão indisponível.');
          streamAgentSession(db, res, job, Number(cursor), {
            tokenHash: hashToken(token), account: accountId, workspace: workspaceId,
            text: (state, sequence) => agents.textOf(id, state, sequence)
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
          if (uuid.test(id) && await deviceDenial(db, id, 'diagnostic', null)) throw new HttpError(403, 'O diagnóstico está desativado para este dispositivo. Veja Integrações em Configurações.');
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
          reserveMessageStream(accountId, res);
          if (!await streamRemoteSession(db, res, token, workspaceId, id, Number(cursor))) {
            throw new HttpError(404, 'Sessão indisponível.');
          }
          return;
        }
      }

      // Campos de reautenticação das páginas de dispositivos e de acesso.
      const reauthView = async () => ({ twoFactor: (await twoFactorState(db, accountId)).status === 'on',
        passkey: passkey.available && await hasPasskey(db, accountId) });
      if (path === '/devices' || path.startsWith('/devices/')) {
        if (!permits(access.role, 'manage')) throw new HttpError(404, 'Página indisponível.');
        const renderDevices = async (code?: Exclude<Awaited<ReturnType<typeof newPairing>>, 'limit'>, error?: ReauthError) => html(devicesPage(
          access, await listDevices(db, workspaceId, accountId), await listBridgeRequests(db, workspaceId, accountId), code, Boolean(desktopKey),
          await reauthView(), error?.message, await hasOpenPairing(db, workspaceId, accountId)
        ), error?.status ?? (code ? 201 : 200));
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
          const fields = await form(req);
          let code: Awaited<ReturnType<typeof newPairing>>;
          try {
            code = await newPairing(db, workspaceId, accountId, token, { password: fields.get('password') ?? '', code: fields.get('code') ?? '' });
          } catch (error) {
            if (!(error instanceof ReauthError)) throw error;
            await log({ action: 'device.pair', actor: accountId, targetKind: 'workspace', targetRef: workspaceId, workspace: workspaceId, result: 'denied' });
            return await renderDevices(undefined, error);
          }
          if (code === 'limit') throw new HttpError(429, 'Muitos códigos de pareamento em aberto. Aguarde o vencimento.');
          if (!code) throw new HttpError(404, 'Workspace indisponível.');
          await log({ action: 'device.pair', actor: accountId, targetKind: 'workspace', targetRef: workspaceId, workspace: workspaceId });
          await alertTo(accountId, 'bridge_pair', access.workspace_name);
          return await renderDevices(code);
        }
        if (method === 'POST' && (path === '/devices/status' || path === '/devices/cancel-request')) {
          const id = (await form(req)).get('id') ?? '';
          if (!uuid.test(id)) throw new HttpError(404, 'Recurso indisponível.');
          if (path.endsWith('/status') && await deviceDenial(db, id, 'diagnostic', null)) throw new HttpError(403, 'O diagnóstico está desativado para este dispositivo. Veja Integrações em Configurações.');
          const operation = path.endsWith('/status') ? requestBridgeStatus : cancelBridgeRequest;
          if (!await operation(db, workspaceId, accountId, id)) throw new HttpError(404, 'Recurso indisponível.');
          return redirect(res, `/devices?workspace=${workspaceId}`);
        }
        if (method === 'POST' && path === '/devices/revoke') {
          const fields = await form(req);
          const target = fields.get('all') === 'workspace' ? null : fields.get('id') ?? '';
          if (target !== null && !uuid.test(target)) throw new HttpError(404, 'Dispositivo indisponível.');
          const revoked = await revokeDevices(db, workspaceId, accountId, target);
          if (target && !revoked.length) throw new HttpError(404, 'Dispositivo indisponível.');
          for (const { id, jobs } of revoked) {
            agents.forgetDevice(id, jobs);
            await log({ action: 'device.revoke', actor: accountId, targetKind: 'device', targetRef: id, workspace: workspaceId });
          }
          return redirect(res, `/devices?workspace=${workspaceId}`);
        }
      }

      if (path === '/access' || path.startsWith('/access/')) {
        if (!permits(access.role, 'members')) throw new HttpError(404, 'Página indisponível.');
        const renderAccess = async (code?: string, flash?: Parameters<typeof accessPage>[5], status = 200) =>
          html(accessPage(access, revision, await listCollaboration(db, workspaceId, accountId), code, await reauthView(), flash, Boolean(phone)), status);
        if (method === 'POST' && path === '/access/role') {
          const fields = await form(req);
          const id = fields.get('id') ?? '';
          const role = fields.get('role') as InviteRole;
          const rawDays = (fields.get('days') ?? '').trim();
          if (role === 'guest' ? !/^\d{1,3}$/.test(rawDays) || !validGuestDays(Number(rawDays)) : rawDays !== '') {
            throw new HttpError(400, `Para mudar para Convidado, informe a validade, de 1 a ${maxGuestDays} dias. Os outros papéis não têm validade.`);
          }
          let changed: boolean | undefined = false;
          try {
            changed = roles.includes(role) && uuid.test(id) && await changeMember(db, workspaceId, accountId, token, id, role, rawDays ? Number(rawDays) : null, { password: fields.get('password') ?? '', code: fields.get('code') ?? '' });
          } catch (error) {
            if (!(error instanceof ReauthError)) throw error;
            await log({ action: `member.role_${role}`, actor: accountId, targetKind: 'account', targetRef: id, workspace: workspaceId, result: 'denied' });
            return await renderAccess(undefined, { form: id, message: error.message, role }, error.status);
          }
          if (roles.includes(role) && uuid.test(id)) {
            await log({ action: `member.role_${role}`, actor: accountId, targetKind: 'account', targetRef: id, workspace: workspaceId, result: changed ? 'ok' : 'denied' });
          }
          if (!changed) throw new HttpError(404, 'Alteração indisponível.');
          if (role === 'administrator') await alertTo(accountId, 'admin_promotion', access.workspace_name);
          return redirect(res, accessLocation);
        }
        if (method === 'POST' && path === '/access/guest-expiry') {
          const fields = await form(req);
          const id = fields.get('id') ?? '';
          const rawDays = (fields.get('days') ?? '').trim();
          if (!uuid.test(id) || (rawDays && (!/^\d{1,3}$/.test(rawDays) || Number(rawDays) < 1 || Number(rawDays) > maxGuestDays))) throw new HttpError(400, `Informe de 1 a ${maxGuestDays} dias, ou deixe em branco para tirar a validade.`);
          const changed = await setGuestExpiry(db, workspaceId, accountId, token, id, rawDays ? Number(rawDays) : null);
          await log({ action: 'member.guest_expiry', actor: accountId, targetKind: 'account', targetRef: id, workspace: workspaceId, result: changed ? 'ok' : 'denied' });
          if (!changed) throw new HttpError(404, 'Alteração indisponível.');
          return redirect(res, accessLocation);
        }
        if (method === 'GET' && path === '/access') {
          return await renderAccess();
        }
        if (method === 'POST' && path === '/access/invites') {
          const fields = await form(req);
          const role = fields.get('role') as InviteRole;
          if (!roles.includes(role)) throw new HttpError(400, 'Papel inválido.');
          const rawDays = (fields.get('days') ?? '').trim();
          if (rawDays && (role !== 'guest' || !/^\d{1,3}$/.test(rawDays) || Number(rawDays) < 1 || Number(rawDays) > maxGuestDays)) throw new HttpError(400, `A validade vale só para convidados, de 1 a ${maxGuestDays} dias.`);
          let code: string | undefined;
          try {
            code = await createInvite(db, workspaceId, accountId, token, role, rawDays ? Number(rawDays) : null, { password: fields.get('password') ?? '', code: fields.get('code') ?? '' });
          } catch (error) {
            if (!(error instanceof ReauthError)) throw error;
            await log({ action: 'invite.create', actor: accountId, targetKind: 'workspace', targetRef: workspaceId, workspace: workspaceId, result: 'denied' });
            return await renderAccess(undefined, { form: 'invite', message: error.message, role, days: rawDays }, error.status);
          }
          await log({ action: 'invite.create', actor: accountId, targetKind: 'workspace', targetRef: workspaceId, workspace: workspaceId, result: code ? 'ok' : 'denied' });
          if (!code) throw new HttpError(404, 'Workspace indisponível.');
          if (role === 'administrator') await alertTo(accountId, 'admin_invite', access.workspace_name);
          return await renderAccess(code, undefined, 201);
        }
        if (method === 'POST' && (path === '/access/revoke-invite' || path === '/access/revoke-member')) {
          const id = (await form(req)).get('id') ?? '';
          if (!uuid.test(id)) throw new HttpError(404, 'Recurso indisponível.');
          const target = path === '/access/revoke-invite' ? 'invite' : 'member';
          const revoked = await revokeAccess(db, workspaceId, accountId, token, target, id);
          await log({ action: target === 'invite' ? 'invite.revoke' : 'member.remove', actor: accountId, targetKind: target === 'invite' ? 'invite' : 'account', targetRef: id,
            workspace: workspaceId, result: revoked ? 'ok' : 'denied' });
          if (!revoked) throw new HttpError(404, 'Recurso indisponível.');
          return redirect(res, accessLocation);
        }
      }

      // Painel do controlador (LGPD, seção 9): só o dono do workspace (permissão "manage"); administradores, membros e convidados recebem 404.
      // Decisões e a exportação pedem senha (e o código da 2FA quando ativa) e travam a sessão; o dono é conferido de novo no SQL.
      if (path === '/workspace-privacy' || path.startsWith('/workspace-privacy/')) {
        if (!permits(access.role, 'manage')) throw new HttpError(404, 'Página indisponível.');
        const panelLocation = (area: string) => `/workspace-privacy?workspace=${workspaceId}&v=${revision}&ok=${area}#${area}`;
        const renderPanel = async (flash?: Flash, status = 200) => {
          const cursor = (url.searchParams.get('cursor') ?? '').slice(0, 200) || undefined;
          const trail = await workspaceTrail(db, accountId, workspaceId, cursor).catch(error => {
            if (error instanceof PrivacyError) throw new HttpError(error.status, error.message);
            throw error;
          });
          const aiPolicy = await getAiPolicy(db, accountId, workspaceId);
          const [policy, counts, requests, ownerHasTwoFactor] = await Promise.all([getPolicy(db, workspaceId), panelCounts(db, workspaceId),
            workspaceRequests(db, accountId, workspaceId), twoFactorActive(db, accountId)]);
          const [notices, wsIncidents, report] = await Promise.all([listWorkspaceNotices(db, accountId, workspaceId), incidentCounts(db, accountId, { workspace: workspaceId }), panelReport(db, accountId, workspaceId)]);
          if (!report) throw new HttpError(404, 'Página indisponível.');
          if (method === 'GET' && !cursor) await log({ action: 'workspace.trail_view', actor: accountId, targetKind: 'workspace', targetRef: workspaceId, workspace: workspaceId });
          return html(workspacePrivacyPage({ access, revision, policy, counts, requests, trail, ownerHasTwoFactor, flash, notices, incidents: wsIncidents, report, aiPolicy }), status);
        };
        // Incidentes do próprio workspace e avisos da CEZBYTE (LGPD fase 5, modelo B). Só o dono (permissão "manage"); cada consulta filtra por workspace.
        const incidentScope = { workspace: workspaceId };
        const panelQuery = `?workspace=${workspaceId}&v=${revision}`;
        const viewScope: ViewScope = { base: '/workspace-privacy/incidents', query: `?workspace=${workspaceId}&amp;v=${revision}`, workspaceName: access.workspace_name,
          listNav: `<nav aria-label="Navegação"><a href="/workspace-privacy${panelQuery.replace('&', '&amp;')}">Privacidade do workspace</a></nav>` };
        if (path === '/workspace-privacy/report') {
          if (method !== 'GET') throw new HttpError(405, 'Método não permitido.');
          const report = await panelReport(db, accountId, workspaceId);
          if (!report) throw new HttpError(404, 'Página indisponível.');
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="talkbyte-workspace-report.json"' })
            .end(JSON.stringify({ format: 'talkbyte-workspace-report-1', generated_at: new Date().toISOString(), workspace: workspaceId, counts: report }, null, 2));
          return;
        }
        const ackRoute = path.match(/^\/workspace-privacy\/notices\/(INC-[0-9]{4}-[A-Z0-9]{8})\/ack$/);
        if (ackRoute) {
          if (method !== 'POST') throw new HttpError(405, 'Método não permitido.');
          const result = await acknowledgeNotice(db, accountId, token, workspaceId, ackRoute[1]);
          if (!result.ok) throw new HttpError(result.reason === 'denied' ? 403 : result.reason === 'already' ? 409 : 404, result.reason === 'already' ? 'A ciência já foi registrada.' : 'Aviso indisponível.');
          return redirect(res, `/workspace-privacy${panelQuery}&ok=incidents#incidents`);
        }
        const wsIncident = path.match(/^\/workspace-privacy\/incidents(?:\/(INC-[0-9]{4}-[A-Z0-9]{8})(?:\/(classify|impact|risk|containment|decide|communicated|note|close|export))?)?$/);
        if (wsIncident) {
          const [, code, verb] = wsIncident;
          const all = url.searchParams.has('all');
          const asPrivacyError = (error: unknown): never => { if (error instanceof PrivacyError) throw new HttpError(error.status, error.message); throw error; };
          const showIncident = async (error = '', status = 200) => {
            const found = await getIncident(db, accountId, token, code, incidentScope);
            if (!found) throw new HttpError(404, 'Incidente indisponível.');
            return html(incidentPage(found, error, url.searchParams.has('ok') && !error ? 'Alteração registrada na linha do tempo.' : '', viewScope), status);
          };
          try {
            if (!code) {
              if (method === 'GET') return html(incidentListPage(await listIncidents(db, accountId, token, all ? 'all' : 'open', incidentScope), all, '', viewScope));
              if (method !== 'POST') throw new HttpError(405, 'Método não permitido.');
              const fields = await form(req);
              const created = await openIncident(db, accountId, token, { title: fields.get('title') ?? '', summary: fields.get('summary') ?? '', category: fields.get('category') ?? '',
                severity: fields.get('severity') ?? '', detected: fields.get('detected') ?? '', occurred: fields.get('occurred') ?? '' }, process.env, incidentScope);
              return redirect(res, `/workspace-privacy/incidents/${created}${panelQuery}&ok=1`);
            }
            if (!verb) {
              if (method !== 'GET') throw new HttpError(405, 'Método não permitido.');
              return await showIncident();
            }
            if (method !== 'POST') throw new HttpError(405, 'Método não permitido.');
            const fields = await form(req);
            if (verb === 'export') {
              const exported = await exportIncident(db, accountId, token, code, incidentScope);
              if (!exported) throw new HttpError(404, 'Incidente indisponível.');
              res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${code}.json"` }).end(JSON.stringify(exported, null, 2));
              return;
            }
            const text = (name: string) => fields.get(name) ?? '';
            if (verb === 'classify') await classifyIncident(db, accountId, token, code, { severity: text('severity'), category: text('category') }, incidentScope);
            else if (verb === 'impact') await setImpact(db, accountId, token, code, { categories: fields.getAll('categories'), count: text('count'), basis: text('basis') }, incidentScope);
            else if (verb === 'risk') await assessRisk(db, accountId, token, code, { criteria: fields.getAll('criteria'), relevant: text('relevant'), notes: text('notes') }, incidentScope);
            else if (verb === 'containment') await setContainment(db, accountId, token, code, { state: text('state'), note: text('note') }, incidentScope);
            else if (verb === 'decide') await decideNotice(db, accountId, token, code, { notice: text('notice'), decision: text('decision'), reason: text('reason') }, incidentScope);
            else if (verb === 'communicated') await markCommunicated(db, accountId, token, code, { notice: text('notice'), reference: text('reference') }, incidentScope);
            else if (verb === 'note') await addNote(db, accountId, token, code, { note: text('note') }, incidentScope);
            else await closeIncident(db, accountId, token, code, { lessons: text('lessons') }, incidentScope);
            return redirect(res, `/workspace-privacy/incidents/${code}${panelQuery}&ok=1`);
          } catch (error) {
            if (error instanceof PrivacyError && (error.status === 400 || error.status === 409)) {
              if (!code) return html(incidentListPage(await listIncidents(db, accountId, token, 'open', incidentScope), false, error.message, viewScope), error.status);
              return await showIncident(error.message, error.status);
            }
            return asPrivacyError(error);
          }
        }
        if (method === 'GET' && path === '/workspace-privacy') {
          const ok = url.searchParams.get('ok');
          const notices: Record<string, string> = { ai: 'Política de IA salva.', retention: 'Retenção salva. Os membros já veem o aviso.', twofactor: 'Política de verificação em duas etapas salva.', incidents: 'Ciência registrada.' };
          return await renderPanel(ok && notices[ok] ? { notice: notices[ok] } : undefined);
        }
        const action = method === 'POST' ? path.match(/^\/workspace-privacy\/(retention|two-factor|export|ai)$/)?.[1] : undefined;
        if (!action) throw new HttpError(method === 'POST' ? 404 : 405, method === 'POST' ? 'Página indisponível.' : 'Método não permitido.');
        const fields = await form(req);
        const area: NonNullable<Flash['area']> = action === 'two-factor' ? 'twofactor' : action === 'export' ? 'export' : action === 'ai' ? 'ai' : 'retention';
        const auditName = action === 'export' ? 'workspace.export_failure' : action === 'retention' ? 'workspace.retention' : action === 'ai' ? 'workspace.ai_policy' : 'workspace.twofactor_policy';
        const target = action === 'ai' ? { targetKind: 'workspace', targetRef: workspaceId } : action === 'export' ? { targetKind: 'workspace', targetRef: workspaceId } : action === 'retention' ? { targetKind: 'retention_days' } : { targetKind: 'twofactor_policy' };
        const denied = async (flash: Flash, status: number) => {
          await log({ action: auditName, actor: accountId, ...target, workspace: workspaceId, result: 'denied' });
          return await renderPanel(flash, status);
        };
        const password = fields.get('password') ?? '';
        if (!password || password.length > maxPasswordLength || !await confirmPassword(password)) return await denied({ area, error: 'Senha incorreta.' }, 403);
        const factor = await requireFactor(db, accountId, token, fields.get('code') ?? '');
        if (factor === 'session') throw new HttpError(403, 'Sessão inválida.');
        if (factor !== 'ok') return await denied({ area, error: codeMessage(factor === 'limited' ? 'limited' : 'code') }, factor === 'limited' ? 429 : 403);
        if (action === 'export') {
          if (!workspaceExportLimit.take(accountId)) throw new HttpError(429, 'Limite de 3 exportações por hora. Tente mais tarde.', 3600);
          const chunks = workspaceExportChunks(db, accountId, workspaceId);
          const head = await chunks.next().catch(error => { if (error instanceof ExportDenied) throw new HttpError(404, 'Página indisponível.'); throw error; });
          await log({ action: 'workspace.export', actor: accountId, targetKind: 'workspace', targetRef: workspaceId, workspace: workspaceId });
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="talkbyte-workspace.json"' });
          try {
            if (!head.done) res.write(head.value);
            for await (const chunk of chunks) {
              if (res.destroyed) return;
              if (!res.write(chunk)) await Promise.race([once(res, 'drain'), once(res, 'close')]);
            }
            res.end();
          } catch { res.destroy(); }
          return;
        }
        if (action === 'ai') {
          const models = parseModels(fields.get('models') ?? '');
          const providers = fields.getAll('provider');
          if (models === undefined || !providers.every(isProvider)) return await renderPanel({ area, error: 'Confira a lista de modelos: até 20 nomes válidos, sem modelos em nuvem.' }, 400);
          if (fields.get('enabled') === '1' && !providers.length) return await renderPanel({ area, error: 'Escolha ao menos um provedor ou desligue a IA.' }, 400);
          const result = await setAiPolicy(db, accountId, token, workspaceId, { enabled: fields.get('enabled') === '1', providers: providers.length ? providers : null, models }, { action: 'workspace.ai_policy' });
          if (!result.ok) return await denied({ area, error: 'Não foi possível salvar. Entre de novo e tente outra vez.' }, result.reason === 'invalid' ? 400 : 403);
          return redirect(res, panelLocation(area));
        }
        let change: Parameters<typeof setPolicy>[4];
        if (action === 'retention') {
          const days = (fields.get('days') ?? '').trim();
          if (days && !/^\d{1,4}$/.test(days)) return await renderPanel({ area, error: 'Informe o número de dias, de 30 a 3650, ou deixe em branco.' }, 400);
          change = { retentionDays: days ? Number(days) : null };
        } else {
          const mode = fields.get('mode');
          if (mode !== 'on' && mode !== 'off') throw new HttpError(400, 'Política inválida.');
          change = { requireTwoFactor: mode === 'on' };
        }
        const result = await setPolicy(db, accountId, token, workspaceId, change);
        if (!result.ok) {
          if (result.reason === 'invalid') return await renderPanel({ area, error: 'Informe o número de dias, de 30 a 3650, ou deixe em branco.' }, 400);
          return await denied({ area, error: 'Não foi possível salvar. Entre de novo e tente outra vez.' }, 403);
        }
        const kept = 'retentionDays' in change ? (change.retentionDays === null ? 'off' : String(change.retentionDays)) : change.requireTwoFactor ? 'on' : 'off';
        await log({ action: auditName, actor: accountId, ...target, targetRef: kept, workspace: workspaceId });
        return redirect(res, panelLocation(area));
      }

      const signedInViewer = viewer;
      async function renderWorkspace(selected: string | null, error = '', status = 200, before: string | null = null) {
        const { channels, active, messages, older, pins } = await scopedRead(db, 'chat', accountId, workspaceId, async tx => {
          const { rows: channels } = await tx.query<Channel>(
            `SELECT channel.id, channel.name,
              -- ANY(ARRAY[…]) com a ordem do índice (channel_id, id DESC): canal parado ou vazio não varre a tabela de mensagens.
              (SELECT m.id::text FROM message m WHERE m.channel_id = ANY(ARRAY[channel.id]) ORDER BY m.channel_id, m.id DESC LIMIT 1) AS latest
              FROM channel
              JOIN workspace_access ON workspace_access.workspace_id = channel.workspace_id
              WHERE channel.workspace_id = $1 AND account_id = $2 ORDER BY (channel.name = 'geral') DESC, channel.name`,
            [workspaceId, accountId]
          );
          const active = selected ? channels.find(channel => channel.id === selected) : channels[0];
          if (!active) throw new HttpError(404, 'Canal indisponível.');
          const size = before === null ? 100 : olderPageSize;
          const { rows: found } = await tx.query<Message>(`
            SELECT recent.id::text AS id, account.name AS author, recent.author_id, CASE WHEN recent.deleted_at IS NULL THEN recent.body ELSE '' END AS body,
              recent.created_at, recent.edited_at IS NOT NULL AS edited, recent.deleted_at IS NOT NULL AS deleted,
              recent.pinned_at IS NOT NULL AND recent.deleted_at IS NULL AS pinned,
              CASE WHEN recent.author_id = $2 THEN split_part(recent.send_key, '.', 1) END AS sent
            FROM (SELECT message.* FROM message JOIN channel ON channel.id = message.channel_id
              JOIN workspace_access ON workspace_access.workspace_id = channel.workspace_id
              WHERE channel_id = $1 AND account_id = $2 AND message.id < coalesce($3::bigint, 9223372036854775807)
              ORDER BY message.id DESC LIMIT $4::int) AS recent
            JOIN account ON account.id = recent.author_id ORDER BY recent.id
          `, [active.id, accountId, before, size + 1]);
          // Uma a mais só para saber se há página anterior.
          const messages = found.slice(-size);
          const older = found.length > size ? messages[0].id : undefined;
          const pins: Pin[] = await listChannelPins(tx, active.id);
          return { channels, active, messages, older, pins };
        });
        // Abrir o canal marca as mensagens exibidas como lidas (o cursor só avança). Página antiga não mexe na marca.
        // `keep`: volta de "marcar como não lida" (ou de salvar sem script), que não deve marcar a conversa como lida.
        const keep = url.searchParams.has('keep');
        if (before === null && !keep && messages.length) await markRead(db, workspaceId, accountId, token, 'channel', active.id, messages[messages.length - 1].id);
        await attachReactions(db, 'channel', messages, accountId);
        const marks = await pageMarks(db, workspaceId, accountId, 'channel', messages);
        html(workspacePage({ ...signedInViewer, access: await listAccess(db, accountId) }, access!, channels, active, messages, error, revision, pins,
          permits(access!.role, 'manage') ? aiNav(`/agent?workspace=${access!.workspace_id}`, await aiChats(accountId, access!.workspace_id, phone), undefined, await notices.unread(accountId, hashToken(token))) : '', older, before !== null,
          { rooms: marks.channels, mentions: marks.mentions, kept: keep && await heldRead(db, accountId, 'channel', active.id) }), status);
      }

      if (method === 'GET' && path === '/search') {
        // Busca de mensagens do workspace atual e das conversas diretas da conta. O acesso é decidido dentro da própria consulta.
        const scope = url.searchParams.get('scope') ?? 'all';
        if (scope !== 'all' && scope !== 'channels' && scope !== 'direct') throw new HttpError(400, 'Escopo de busca inválido.');
        const raw = url.searchParams.get('q');
        if (raw === null) return html(searchPage(viewer, access, '', scope as SearchScope, undefined));
        const checked = cleanTerm(raw.slice(0, 400));
        if ('error' in checked) return html(searchPage(viewer, access, raw.slice(0, 80), scope as SearchScope, undefined, checked.error), 400);
        const before = url.searchParams.get('before');
        const cursor = before === null ? undefined : parseCursor(before);
        if (before !== null && !cursor) throw new HttpError(400, 'Cursor inválido.');
        if (!searchLimit.take(accountId)) throw new HttpError(429, 'Muitas buscas. Aguarde um minuto e tente de novo.', 60);
        const result = await searchMessages(db, workspaceId, accountId, checked.term, scope as SearchScope, cursor).catch(error => {
          if (error instanceof SearchTimeout) throw new HttpError(503, 'A busca demorou demais. Use um termo mais específico.', 5);
          throw error;
        });
        return html(searchPage(viewer, access, checked.term, scope as SearchScope, result, '', cursor !== undefined));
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
          await attachReactions(db, 'channel', [thread.parent], accountId);
          await attachReactions(db, 'thread', thread.replies, accountId);
          await attachSaved(db, 'channel', [thread.parent], accountId);
          await attachSaved(db, 'thread', thread.replies, accountId);
          return html(threadPage(viewer, access, thread, before !== null, revision));
        }
        if (method === 'POST' && path === '/threads/reply') {
          if (!permits(access.role, 'write')) throw new HttpError(403, 'Sem permissão para responder.');
          const fields = await form(req);
          const body = cleanMessage(fields.get('body') ?? '');
          if (!body || body.length > 2000 || body.includes('\0')) throw new HttpError(400, 'Resposta inválida.');
          const wait = rate.send.wait(accountId);
          if (wait) return tooFast(wait, new URLSearchParams({ body, key: fields.get('key') ?? '' }), threadUrl);
          if (!await sendChannelReply(db, workspaceId, accountId, token, channel, parent, body, fields.get('key'))) {
            throw new HttpError(404, 'Thread indisponível.');
          }
          return redirect(res, threadUrl + '#composer');
        }
        if (method === 'GET' && path === '/threads/events') {
          const cursor = req.headers['last-event-id'] ?? url.searchParams.get('after') ?? '0';
          if (typeof cursor !== 'string' || !validCursor(cursor)) throw new HttpError(400, 'Cursor inválido.');
          reserveMessageStream(accountId, res);
          if (!await streamChannelThread(db, res, token, workspaceId, channel, parent, cursor, accountId, url.searchParams.get('since'))) {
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
          // Só a visão recente marca como lida; o arquivo (before) mostra mensagens antigas.
          const keep = url.searchParams.has('keep');
          if (thread && conversation && before === null && !keep && thread.messages.length) {
            await markRead(db, workspaceId, accountId, token, 'direct', conversation, thread.messages[thread.messages.length - 1].id);
          }
          if (thread) await attachReactions(db, 'direct', thread.messages, accountId);
          const marks = await pageMarks(db, workspaceId, accountId, 'direct', thread?.messages);
          const { contacts, conversations } = await listDirect(db, workspaceId, accountId, filter);
          const peer = thread && conversation ? await directPeer(db, accountId, conversation) : undefined;
          const statuses = await visibleStatuses(db, accountId, [...contacts.map(contact => contact.id), ...(peer ? [peer] : [])]);
          return html(directPage(viewer, access, contacts, conversations, filter, revision,
            thread && conversation ? { ...thread, id: conversation, archive: before !== null } : undefined, {
              peer: statusLine(peer ? statuses.get(peer) : undefined),
              contacts: new Map(contacts.flatMap(contact => statuses.has(contact.id) ? [[contact.id, statusLine(statuses.get(contact.id))] as const] : []))
            }, marks.directs, keep && !!conversation && await heldRead(db, accountId, 'direct', conversation)));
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
          const body = cleanMessage(fields.get('body') ?? '');
          if (!body || body.length > 2000 || body.includes('\0')) throw new HttpError(400, 'Mensagem inválida.');
          if (uuid.test(id) && await directPeerRemoved(db, workspaceId, accountId, id)) {
            throw new HttpError(409, 'Esta conta foi removida: não é possível responder nesta conversa.');
          }
          const wait = rate.send.wait(accountId);
          if (wait) return tooFast(wait, new URLSearchParams({ conversation: id, body, key: fields.get('key') ?? '' }), directUrl);
          if (!uuid.test(id) || !await sendDirect(db, workspaceId, accountId, token, id, body, fields.get('key'))) {
            throw new HttpError(404, 'Conversa indisponível.');
          }
          return redirect(res, `${directUrl}&conversation=${id}#composer`);
        }
        if (method === 'GET' && path === '/direct/events') {
          if (!conversation || !uuid.test(conversation)) throw new HttpError(404, 'Conversa indisponível.');
          const cursor = req.headers['last-event-id'] ?? url.searchParams.get('after') ?? '0';
          if (typeof cursor !== 'string' || !validCursor(cursor)) throw new HttpError(400, 'Cursor inválido.');
          reserveMessageStream(accountId, res);
          if (!await streamDirect(db, res, token, workspaceId, conversation, cursor, accountId, url.searchParams.get('since'))) {
            throw new HttpError(404, 'Conversa indisponível.');
          }
          return;
        }
      }

      if (method === 'POST' && path === '/typing') {
        // Aviso efêmero de digitação: só leitura no banco, sem gravar nada. Recusas e excesso não vazam estado.
        const fields = await form(req, 512);
        const kind = fields.get('kind');
        const target = fields.get('target') ?? '';
        const parent = fields.get('parent') ?? '';
        const wait = liveHub(db).presence.budget(accountId);
        if (wait) throw new HttpError(429, 'Muitos avisos de digitação.', wait);
        if ((kind !== 'channel' && kind !== 'direct' && kind !== 'thread') || !uuid.test(target) || (kind === 'thread' && !validCursor(parent))) {
          throw new HttpError(400, 'Pedido inválido.');
        }
        if (!permits(access.role, 'write') || !await canType(db, workspaceId, accountId, token, kind, target, parent)) {
          throw new HttpError(404, 'Sala indisponível.');
        }
        liveHub(db).presence.typing(workspaceId, kind, target, accountId, Date.now(), kind === 'thread' ? parent : null);
        res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
        return;
      }
      if (method === 'GET' && path === '/events') {
        const channel = url.searchParams.get('channel') ?? '';
        const cursor = req.headers['last-event-id'] ?? url.searchParams.get('after') ?? '0';
        if (!uuid.test(channel)) throw new HttpError(404, 'Canal indisponível.');
        if (typeof cursor !== 'string' || !validCursor(cursor)) throw new HttpError(400, 'Cursor inválido.');
        reserveMessageStream(accountId, res);
        if (!await openStream(db, res, token, workspaceId, channel, cursor, accountId, url.searchParams.get('since'))) {
          throw new HttpError(404, 'Canal indisponível.');
        }
        return;
      }

      if (method === 'GET' && path === '/') {
        const before = url.searchParams.get('before');
        if (before !== null && !validCursor(before)) throw new HttpError(400, 'Cursor inválido.');
        return await renderWorkspace(url.searchParams.get('channel'), '', 200, before);
      }
      if (method === 'POST' && path === '/channels') {
        if (!permits(access.role, 'channels')) throw new HttpError(403, 'Sem permissão para criar canais.');
        const name = ((await form(req)).get('name') ?? '').trim().toLowerCase();
        if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N}-]{0,39}$/u.test(name) || hasHidden(name)) {
          return await renderWorkspace(null, 'Use até 40 letras, números ou hífens.', 400);
        }
        try {
          const channel = await createChannel(db, workspaceId, accountId, token, name);
          if (!channel) throw new HttpError(404, 'Workspace indisponível.');
          await log({ action: 'channel.create', actor: accountId, targetKind: 'channel', targetRef: channel, workspace: workspaceId });
          return redirect(res, `/?channel=${channel}${workspaceQuery}`);
        } catch (error) {
          if (error instanceof ResourceLimit) return await renderWorkspace(null, error.message, error.status);
          if (!isUniqueViolation(error)) throw error;
          return await renderWorkspace(null, 'Já existe um canal com esse nome.', 409);
        }
      }
      if (method === 'POST' && path === '/messages') {
        if (!permits(access.role, 'write')) throw new HttpError(403, 'Sem permissão para enviar mensagens.');
        const fields = await form(req);
        const channel = fields.get('channel') ?? '';
        const body = cleanMessage(fields.get('body') ?? '');
        if (!uuid.test(channel)) throw new HttpError(404, 'Canal indisponível.');
        if (!body || body.length > 2000 || body.includes('\0')) {
          return await renderWorkspace(channel, 'Digite uma mensagem com até 2.000 caracteres.', 400);
        }
        const wait = rate.send.wait(accountId);
        if (wait) return tooFast(wait, new URLSearchParams({ channel, body, key: fields.get('key') ?? '' }), `/?channel=${channel}${workspaceQuery}`);
        if (!await sendChannelMessage(db, workspaceId, accountId, token, channel, body, fields.get('key'))) {
          throw new HttpError(404, 'Canal indisponível.');
        }
        return redirect(res, `/?channel=${channel}${workspaceQuery}#composer`);
      }
      if (method === 'POST' && (path === '/messages/edit' || path === '/messages/delete')) {
        // Só o autor altera a própria mensagem. Resposta idêntica para "não existe", "não é sua" e "sem acesso".
        if (!permits(access.role, 'write')) throw new HttpError(403, 'Sem permissão para alterar mensagens.');
        const fields = await form(req);
        const kind = fields.get('kind');
        const id = fields.get('id') ?? '';
        if ((kind !== 'channel' && kind !== 'thread' && kind !== 'direct') || !validCursor(id)) throw new HttpError(404, 'Mensagem indisponível.');
        const editing = path === '/messages/edit';
        const body = editing ? cleanMessage(fields.get('body') ?? '') : null;
        if (body !== null && (!body || body.length > 2000 || body.includes('\0'))) throw new HttpError(400, 'Mensagem inválida.');
        const wait = rate.change.wait(accountId);
        if (wait) return tooFast(wait, fields, `/?workspace=${workspaceId}`);
        const where = await changeMessage(db, workspaceId, accountId, token, kind, id, body);
        if (!where) throw new HttpError(404, 'Mensagem indisponível.');
        // Editar ou apagar a mensagem raiz pela página da thread volta para a thread (o endereço vem do servidor).
        if (kind === 'channel' && fields.get('from') === 'thread') return redirect(res, `/threads?workspace=${workspaceId}&channel=${where.channel}&message=${id}`);
        // Mensagem antiga: volta para a página em que ela está, não para o fim da conversa.
        const older = await olderParam(db, kind, (where.conversation ?? where.parent ?? where.channel)!, id);
        const spot = older ? `#m-${kind}-${id}` : '';
        if (where.conversation) return redirect(res, `/direct?workspace=${workspaceId}&conversation=${where.conversation}${older}${spot || '#composer'}`);
        if (where.parent) return redirect(res, `/threads?workspace=${workspaceId}&channel=${where.channel}&message=${where.parent}${older}${spot}`);
        return redirect(res, `/?channel=${where.channel}${workspaceQuery}${older}${spot || '#composer'}`);
      }
      if (method === 'POST' && path === '/messages/pin') {
        // Só dono e administrador. Resposta idêntica para "não existe", "apagada" e "sem acesso". Fixadas: no máximo 5 por canal.
        if (!permits(access.role, 'channels')) throw new HttpError(403, 'Só o dono e os administradores fixam mensagens.');
        const fields = await form(req, 1024);
        const id = fields.get('id') ?? '';
        const pin = fields.get('pin');
        if (!validCursor(id) || (pin !== '0' && pin !== '1')) throw new HttpError(404, 'Mensagem indisponível.');
        limit(rate.pin, accountId, 'Muitas fixações seguidas. Aguarde um pouco.');
        try {
          const result = await setChannelPin(db, workspaceId, accountId, token, id, pin === '1');
          if (!result) throw new HttpError(404, 'Mensagem indisponível.');
          if (result.changed) await log({ action: pin === '1' ? 'message.pin' : 'message.unpin', actor: accountId, targetKind: 'message', targetRef: id, workspace: workspaceId });
          return redirect(res, `/?channel=${result.channel}${workspaceQuery}${await olderParam(db, 'channel', result.channel, id)}#m-channel-${id}`);
        } catch (error) {
          if (error instanceof ResourceLimit) {
            const { rows: [home] } = await db.query<{ channel: string }>(
              'SELECT m.channel_id::text AS channel FROM message m JOIN channel c ON c.id = m.channel_id WHERE m.id = $1::bigint AND c.workspace_id = $2', [id, workspaceId]);
            return await renderWorkspace(home?.channel ?? null, error.message, error.status);
          }
          throw error;
        }
      }
      if (method === 'POST' && (path === '/messages/save' || path === '/messages/unread')) {
        const saving = path === '/messages/save';
        const fields = await form(req, 1024);
        const kind = fields.get('kind');
        const id = fields.get('id') ?? '';
        const save = fields.get('save');
        if ((kind !== 'channel' && kind !== 'thread' && kind !== 'direct') || !validCursor(id) || (saving ? save !== '0' && save !== '1' : kind === 'thread')) {
          throw new HttpError(404, 'Mensagem indisponível.');
        }
        limit(rate.toggle, accountId);
        const json = (req.headers.accept ?? '').includes('application/json');
        let target: string, spot: { channel: string | null; parent: string | null; conversation: string | null };
        if (saving) {
          const where = await setSaved(db, workspaceId, accountId, token, kind, id, save === '1');
          if (!where) throw new HttpError(404, 'Mensagem indisponível.');
          liveHub(db).personal(accountId, { type: 'saved', kind, id, saved: save === '1' });
          if (json) return jsonReply(res, 200, { saved: save === '1' });
          spot = where;
          target = (where.conversation ?? where.parent ?? where.channel)!;
        } else {
          const room = await markUnread(db, workspaceId, accountId, token, kind as 'channel' | 'direct', id);
          if (!room) throw new HttpError(404, 'Mensagem indisponível.');
          liveHub(db).personal(accountId, { type: 'unread', room, id });
          if (json) return jsonReply(res, 200, { unread: true });
          spot = { channel: kind === 'channel' ? room : null, parent: null, conversation: kind === 'direct' ? room : null };
          target = room;
        }
        const anchor = `#m-${kind}-${id}`;
        if (kind === 'channel' && fields.get('from') === 'thread') return redirect(res, `/threads?workspace=${workspaceId}&channel=${spot.channel}&message=${id}${anchor}`);
        const older = await olderParam(db, kind, target, id);
        if (spot.conversation) return redirect(res, `/direct?workspace=${workspaceId}&conversation=${spot.conversation}&keep=1${older}${anchor}`);
        if (spot.parent) return redirect(res, `/threads?workspace=${workspaceId}&channel=${spot.channel}&message=${spot.parent}${older}${anchor}`);
        return redirect(res, `/?channel=${spot.channel}${workspaceQuery}&keep=1${older}${anchor}`);
      }
      if (method === 'POST' && path === '/mute') {
        const fields = await form(req, 1024);
        const kind = fields.get('kind');
        const target = fields.get('target') ?? '';
        const duration = fields.get('duration') ?? '';
        if ((kind !== 'channel' && kind !== 'direct') || !uuid.test(target) || (duration !== 'off' && !isMuteDuration(duration))) {
          throw new HttpError(404, 'Conversa indisponível.');
        }
        limit(rate.toggle, accountId);
        const result = await setMute(db, workspaceId, accountId, token, kind, target, duration, fields.get('mentions') === '1');
        if (!result) throw new HttpError(404, 'Conversa indisponível.');
        liveHub(db).personal(accountId, { type: 'mute', target, muted: result.mute !== null, label: muteLabel(result.mute) });
        return redirect(res, kind === 'channel' ? `/?channel=${target}${workspaceQuery}` : `/direct?workspace=${workspaceId}&conversation=${target}`);
      }
      if (method === 'POST' && path === '/messages/react') {
        // Reagir exige poder escrever. Resposta idêntica para "não existe", "apagada" e "sem acesso". O limite é por conta, em memória.
        if (!permits(access.role, 'write')) throw new HttpError(403, 'Sem permissão para reagir.');
        const fields = await form(req, 1024);
        const kind = fields.get('kind');
        const id = fields.get('id') ?? '';
        const code = fields.get('code');
        if ((kind !== 'channel' && kind !== 'thread' && kind !== 'direct') || !validCursor(id) || !isReactionCode(code)) throw new HttpError(404, 'Mensagem indisponível.');
        if (!reactLimit.take(accountId)) throw new HttpError(429, 'Muitas reações em pouco tempo. Aguarde um minuto.', 60);
        const result = await toggleReaction(db, workspaceId, accountId, token, kind, id, code);
        if (!result) throw new HttpError(404, 'Mensagem indisponível.');
        if ((req.headers.accept ?? '').includes('application/json')) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ reactions: result.reactions }));
          return;
        }
        const anchor = `#m-${kind}-${id}`;
        const { where } = result;
        if (kind === 'channel' && fields.get('from') === 'thread') return redirect(res, `/threads?workspace=${workspaceId}&channel=${where.channel}&message=${id}${anchor}`);
        const older = await olderParam(db, kind, (where.conversation ?? where.parent ?? where.channel)!, id);
        if (where.conversation) return redirect(res, `/direct?workspace=${workspaceId}&conversation=${where.conversation}${older}${anchor}`);
        if (where.parent) return redirect(res, `/threads?workspace=${workspaceId}&channel=${where.channel}&message=${where.parent}${older}${anchor}`);
        return redirect(res, `/?channel=${where.channel}${workspaceQuery}${older}${anchor}`);
      }
      throw new HttpError(404, 'Página não encontrada.');
    } catch (error) {
      if (res.headersSent) { res.end(); return; }
      if (error instanceof DatabaseUnavailable) {
        res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" }).end(error.message);
        return;
      }
      if (error instanceof SecretUnavailable) {
        // Modo degradado: a mensagem (sem segredo) vai ao usuário; contas sem 2FA nem chegam aqui.
        res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' }).end(error.message);
        return;
      }
      if (error instanceof SecretKeyError) {
        // Falha fechada: sem a chave certa a 2FA não abre. A mensagem não carrega segredo.
        console.error(error.message);
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Chave do servidor incompatível. Veja o log do servidor.');
        return;
      }
      if (error instanceof FactorRequired) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' }).end(factorRequiredPage(error.role, error.gap)('classic'));
        return;
      }
      const known = error instanceof HttpError || error instanceof ResourceLimit || error instanceof PhoneSessionError || error instanceof PasswordBusy;
      const status = known ? error.status : 500;
      if (status === 500) console.error('Falha interna ao processar requisição.');
      if (known && error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
      if (known && (status === 401 || status === 404) && req.method === 'GET' && req.headers.accept?.includes('text/html')) {
        res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }).end(errorPage(status, error.message)(errorTheme));
        return;
      }
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end(known ? error.message : 'Erro interno.');
    }
  };
  // Aberturas de stream entram em fila (2 por vez): uma rajada de reconexões não estoura a fila do pool com 503.
  // Antes da fila só passa sessão viva: uma consulta barata, com porta própria. Quem insiste com sessão inválida cai numa via lenta
  // do próprio endereço, sem bloquear quem tem sessão válida na mesma rede.
  // Aberturas de stream entram em fila (2 por vez): uma rajada de reconexões não estoura a fila do pool com 503.
  const openGate = createGate(2, 2000, 15_000);
  const sessionGate = createGate(4, 4000, 15_000);
  const suspectGate = createGate(1, 500, 10_000);
  const staleStreams = new Rate(rates.anonymousStream);
  let openStreams = 0;
  const refuseStream = (res: ServerResponse, status: number, wait: number, message: string) => {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': String(wait) }).end(message);
  };
  const busy = (res: ServerResponse, wait = 2) => refuseStream(res, 503, wait, 'Servidor ocupado. Tente novamente.');
  async function openEventStream(req: IncomingMessage, res: ServerResponse) {
    const address = limitKey(req);
    const sent = req.headers.cookie?.match(publicOrigin?.startsWith('https://') ? hostCookie : plainCookie)?.[1];
    if (!sent) {
      // Sem cookie nada é consultado nem enfileirado: a rota só recusa.
      const wait = rate.anonymousStream.wait(address);
      return wait ? refuseStream(res, 429, wait, later) : handle(req, res);
    }
    const releaseCheck = await (staleStreams.retryAfter(address) ? suspectGate : sessionGate)();
    if (!releaseCheck) return busy(res);
    try {
      const { rows } = await db.query('SELECT 1 FROM session WHERE token_hash = $1 AND expires_at > now()', [hashToken(sent)]);
      if (!rows.length) {
        const wait = staleStreams.wait(address);
        return wait ? refuseStream(res, 429, wait, later) : await handle(req, res);
      }
    } catch {
      return busy(res);
    } finally { releaseCheck(); }
    if (res.destroyed) return;
    if (openStreams >= streamCaps.physical) return busy(res, 10);
    openStreams++;
    res.once('close', () => { openStreams--; });
    const release = await openGate();
    if (!release) return busy(res);
    try { if (!req.destroyed) await handle(req, res); } finally { release(); }
  }
  const { maxHeadersCount, ...limits } = httpLimits;
  const server = createServer(limits, async (req, res) => {
    if (req.method !== 'GET' || !(req.url ?? '').split('?')[0].endsWith('/events')) return handle(req, res);
    return openEventStream(req, res);
  });
  bound = () => { const at = server.address(); return at && typeof at === 'object' ? at.address : undefined; };
  server.maxHeadersCount = maxHeadersCount;
  let sweeping = false;
  const cleanup = setInterval(async () => {
    if (sweeping) return;
    sweeping = true;
    try { await agents.sweep(); } catch { console.error('Falha ao expirar sessões de agente.'); }
    finally { sweeping = false; }
  }, 1000).unref();
  let renewing = false;
  const lease = setInterval(async () => {
    if (renewing) return;
    renewing = true;
    try { await agents.renewLeases(); } catch { console.error('Falha ao renovar o lease dos jobs de agente.'); }
    finally { renewing = false; }
  }, renewMs).unref();
  const stopRetention = startRetention(db);
  // Lembretes estimados de limite (só para quem ligou): conferidos a cada 30 s.
  const reminders = setInterval(() => void notices.sweep().catch(() => console.error('Falha ao verificar lembretes de limite.')), 30_000);
  reminders.unref();
  server.once('close', () => { calls.close(); feedEvents.close(); clearInterval(cleanup); clearInterval(lease); clearInterval(reminders); stopRetention(); });
  return server;
}
