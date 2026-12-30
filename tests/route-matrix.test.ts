import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Matriz de rotas da Etapa 12 (docs/SECURITY_AUDIT.md). Duas garantias:
//  1. O teste varre server.ts atrás de literais de rota e exige que todos estejam classificados em ROUTES
//     (e que ROUTES não cite rota que sumiu): criar rota sem classificá-la falha aqui.
//  2. Para cada entrada, a matriz gerada confere sem sessão, Origin, método errado, outra conta e papel.
// Dados sintéticos, banco em memória. Nenhuma resposta pode ser 5xx.

type RouteClass = 'public' | 'session' | 'bridge' | 'mobile' | 'desktop';
type Fixtures = {
  A: string; B: string; C: string; D: string; ws: string; aId: string; bId: string; channel: string; message: string; conversation: string;
  community: string; room: string; post: string; comment: string; skill: string; source: string; invite: string; fake: string;
};
type Entry = {
  method: 'GET' | 'POST';
  path: (f: Fixtures) => string;
  cls: RouteClass;
  covers: string[];
  body?: (f: Fixtures) => Record<string, string>;
  /** Sem sessão em rota pública: status esperado. Padrão 200. */
  anon?: number;
  /** Rota de recurso alheio: outra conta recebe 403/404 e nunca o conteúdo do dono. */
  cross?: boolean;
  /** Status extra aceito para outra conta (denúncia inexistente responde 409 antes do papel; ver SECURITY_AUDIT). */
  crossAlso?: number[];
  /** Dentro de um workspace: a mesma rota com ?workspace= de outra conta dá 404. */
  workspace?: boolean;
  /** Papel mínimo; um convidado (guest) recebe 403/404. */
  need?: 'write' | 'channels' | 'members' | 'manage';
  /** A mesma rota também responde a GET (pula a troca de método). */
  alsoGet?: boolean;
  /** Fluxo SSE: só sondagens que terminam (sem sessão, outra conta). */
  sse?: boolean;
};

const post = (path: string, covers: string[], more: Partial<Entry> = {}): Entry =>
  ({ method: 'POST', path: () => path, cls: 'session', covers, ...more });
const get = (path: string, covers: string[], more: Partial<Entry> = {}): Entry =>
  ({ method: 'GET', path: () => path, cls: 'session', covers, ...more });
const pub = (path: string, covers: string[] = [path]): Entry => get(path, covers, { cls: 'public' });

const assetPaths = ['/style.css', '/manifest.webmanifest', '/system-theme.js', '/appearance.js', '/settings-device.js', '/pwa-client.js',
  '/pwa-offline.js', '/pwa/offline.html', '/pwa/offline.css', '/pwa/icon-180.png', '/pwa/icon-192.png', '/pwa/icon-512.png', '/panels.js',
  '/live.js', '/call.js', '/call-voice.js', '/call-status.js', '/mux.js', '/posts-live.js', '/limits.js', '/agent.js', '/remote.js', '/community.js', '/community-thread.js', '/community-reactions.js', '/passkey.js', '/link.js', '/desktop-link.js', '/desktop-backup.js', '/goto.js', '/avatar.js'];
const bridgePaths = ['/api/bridge/v1/pair', '/api/bridge/v1/heartbeat', '/api/bridge/v1/rotate', '/api/bridge/v1/requests/next', '/api/bridge/v1/requests/decide',
  '/api/bridge/v1/sessions/next', '/api/bridge/v1/sessions/transition', '/api/bridge/v1/agent/limit', '/api/bridge/v1/agent/next',
  '/api/bridge/v1/agent/state', '/api/bridge/v1/agent/event', '/api/bridge/v1/agent/grant', '/api/bridge/v1/agent/dispatch'];

const skillMarkdown = '---\nname: revisor\ndescription: Resumo\n---\nCorpo\n';
const secret = 'segredo-da-conta-A';

export const ROUTES: Entry[] = [
  // Públicas
  pub('/login'), pub('/register'), pub('/health'), pub('/health/live'), pub('/health/ready'), pub('/brand/cezbyte.png'),
  ...assetPaths.map(path => pub(path)),
  { ...post('/login', []), cls: 'public', anon: 400, body: () => ({ email: 'x', password: 'x' }), alsoGet: true },
  { ...post('/login/code', ['/login/code']), cls: 'public', anon: 401, body: () => ({ mode: 'totp', code: '000000' }), alsoGet: true },
  { ...post('/register', []), cls: 'public', anon: 400, body: () => ({ email: 'x', age: '1', password: 'x' }), alsoGet: true },
  // Canal público de privacidade (LGPD): sem login, limite de taxa por IP, sem coletar documentos
  pub('/privacidade'),
  { ...post('/privacidade/solicitar', ['/privacidade/solicitar']), cls: 'public', anon: 400, body: () => ({ kind: 'inventado', detail: 'x' }) },
  get('/privacidade/acompanhar', ['/privacidade/acompanhar'], { cls: 'public', anon: 404 }),
  { ...get('', ['re:/^\\/privacidade\\/documentos\\/([0-9a-f-]{36})$/'], { cls: 'public', anon: 404 }), path: f => `/privacidade/documentos/${f.fake}` },
  pub('/recover'),
  { ...post('/recover', []), cls: 'public', anon: 400, body: () => ({ identifier: 'x', key: 'x', password: 'x' }), alsoGet: true },
  // Bridge e agentes: credencial própria no cabeçalho, sem Origin
  ...bridgePaths.map(path => post(path, [path], { cls: 'bridge' })),
  // Conta
  get('/', ['/']), post('/logout', ['/logout']), get('/settings', ['/settings'], { alsoGet: true }),
  post('/settings', [], { body: () => ({ theme: 'classic' }), alsoGet: true }),
  post('/settings/home', ['/settings/home'], { body: () => ({ home: 'workspace' }) }),
  { ...post('/mute', ['/mute'], { body: f => ({ kind: 'channel', target: f.channel, duration: '1h' }) }), path: f => `/mute?workspace=${f.ws}`, cross: true, workspace: true },
  { ...post('/messages/save', ['/messages/save'], { body: f => ({ kind: 'channel', id: f.message, save: '1' }) }), path: f => `/messages/save?workspace=${f.ws}`, cross: true, workspace: true },
  { ...post('/messages/unread', ['/messages/unread'], { body: f => ({ kind: 'channel', id: f.message }) }), path: f => `/messages/unread?workspace=${f.ws}`, cross: true, workspace: true },
  get('/saved', ['/saved'], { alsoGet: true }), post('/saved', [], { body: () => ({ id: '999999', action: 'done' }), cross: true, alsoGet: true }),
  get('/goto.json', ['/goto.json']),
  post('/profile/status', ['/profile/status'], { body: () => ({ emoji: '☕', body: 'café', duration: '1h' }) }),
  get('/settings/privacy', ['/settings/privacy']),
  post('/settings/privacy/correct', ['/settings/privacy/correct'], { body: () => ({ name: 'Dona', username: 'dona-matriz' }) }),
  post('/settings/privacy/preference', ['/settings/privacy/preference'], { body: () => ({ purpose: 'presence', choice: 'on' }) }),
  post('/settings/privacy/sessions/revoke', ['/settings/privacy/sessions/revoke'], { body: f => ({ id: f.fake }) }),
  post('/settings/privacy/documents/accept', ['/settings/privacy/documents/accept'], { body: f => ({ id: f.fake }) }),
  post('/settings/privacy/requests', ['/settings/privacy/requests'], { body: () => ({ kind: 'access' }) }),
  { ...get('', ['re:/^\\/settings\\/privacy\\/requests\\/(LGPD-[0-9]{4}-[A-Z0-9]{8})(\\/withdraw)?$/'], { cross: true }), path: () => '/settings/privacy/requests/LGPD-2026-AAAAAAAA' },
  { ...post('', [], { cross: true }), path: () => '/settings/privacy/requests/LGPD-2026-AAAAAAAA/withdraw' },
  get('/settings/privacy/queue', ['/settings/privacy/queue']),
  // Trilha de auditoria e incidentes (LGPD fase 3): só responsáveis com 2FA; qualquer outra conta recebe 404 sem conteúdo
  get('/settings/privacy/audit', ['/settings/privacy/audit']),
  get('/settings/privacy/incidents', ['re:/^\\/settings\\/privacy\\/incidents(?:\\/(INC-[0-9]{4}-[A-Z0-9]{8})(?:\\/(classify|impact|risk|containment|decide|communicated|note|close|export|workspaces))?)?$/']),
  post('/settings/privacy/incidents', [], { body: () => ({ title: 'Teste', summary: 'Resumo de teste longo.', category: 'other', severity: 'low' }), alsoGet: true }),
  { ...get('', [], { cross: true }), path: () => '/settings/privacy/incidents/INC-2026-AAAAAAAA' },
  ...(['classify', 'impact', 'risk', 'containment', 'decide', 'communicated', 'note', 'close', 'export', 'workspaces'] as const).map(verb => ({
    ...post('', [], { cross: true, body: () => ({ severity: 'low', category: 'other', notice: 'anpd', decision: 'notify', note: 'Anotação de teste.', workspaces: '00000000-0000-4000-8000-000000000000', message: 'Mensagem de teste longa.', lessons: 'Lições de teste longas.' }) }),
    path: () => `/settings/privacy/incidents/INC-2026-AAAAAAAA/${verb}`
  })),
  { ...get('', ['re:/^\\/settings\\/privacy\\/queue\\/(LGPD-[0-9]{4}-[A-Z0-9]{8})(?:\\/(decide|escalate|block|release))?$/'], { cross: true }), path: () => '/settings/privacy/queue/LGPD-2026-AAAAAAAA' },
  { ...post('', [], { cross: true, body: () => ({ decision: 'answered', response: 'Resposta de teste longa.' }) }), path: () => '/settings/privacy/queue/LGPD-2026-AAAAAAAA/decide' },
  { ...post('', [], { cross: true }), path: () => '/settings/privacy/queue/LGPD-2026-AAAAAAAA/escalate' },
  { ...post('', [], { cross: true }), path: () => '/settings/privacy/queue/LGPD-2026-AAAAAAAA/block' },
  { ...post('', [], { cross: true }), path: () => '/settings/privacy/queue/LGPD-2026-AAAAAAAA/release' },
  post('/settings/presence', ['/settings/presence'], { body: () => ({ presence: 'visible' }) }),
  post('/settings/export', ['/settings/export'], { body: () => ({ password: 'senha-errada-123' }) }),
  post('/settings/deletion/request', ['/settings/deletion/request'], { body: () => ({ password: 'senha-errada-123', username: 'nao-confere' }) }),
  post('/settings/deletion/cancel', ['/settings/deletion/cancel'], { body: () => ({ password: 'senha-errada-123' }) }),
  post('/settings/password', ['/settings/password'], { body: () => ({ current: 'senha-errada-123', password: 'x', confirm: 'x' }) }),
  // Passkeys: com a origem 127.0.0.1 da matriz o WebAuthn fica indisponível (rpId não pode ser IP), então as rotas respondem 400 e nunca 5xx.
  ...['/login/passkey/options', '/login/passkey/verify', '/login/code/passkey/options', '/login/code/passkey/verify']
    .map(path => ({ ...post(path, [path]), cls: 'public' as const, anon: 400 })),
  post('/settings/passkeys/options', ['/settings/passkeys/options'], { body: () => ({ password: 'senha-errada-123' }) }),
  post('/settings/passkeys/register', ['/settings/passkeys/register'], { body: () => ({ payload: '{}' }) }),
  post('/settings/passkeys/remove', ['/settings/passkeys/remove'], { body: f => ({ id: f.fake, password: 'senha-errada-123' }) }),
  get('/settings/privacy/audit/verify', ['/settings/privacy/audit/verify']),
  post('/settings/privacy/audit/verify', [], { alsoGet: true }),
  get('/settings/privacy/emergency', ['/settings/privacy/emergency']),
  post('/settings/stepup/options', ['/settings/stepup/options']),
  post('/settings/stepup/verify', ['/settings/stepup/verify'], { body: () => ({ payload: '{}' }) }),
  get('/settings/remote-status', ['/settings/remote-status']),
  get('/settings/alerts', ['/settings/alerts']),
  get('/settings/notifications', ['/settings/notifications'], { alsoGet: true }),
  post('/settings/notifications', [], { alsoGet: true }),
  post('/settings/notifications/feed', ['/settings/notifications/feed']),
  // Feed, parte 2: avisos, busca, listas de pessoas e bloqueio
  get('/posts/notifications', ['/posts/notifications']),
  post('/posts/notifications/read', ['/posts/notifications/read'], { body: () => ({ id: 'all' }) }),
  get('/posts/search', ['/posts/search']),
  get('/posts/blocked', ['/posts/blocked']),
  post('/posts/discovery', ['/posts/discovery'], { body: () => ({ choice: 'dismiss' }) }),
  post('/posts/block', ['/posts/block'], { body: f => ({ account: f.fake, action: 'block' }) }),
  { ...get('', ['re:/^\\/posts\\/u\\/([a-z][a-z0-9_-]{2,29})\\/(followers|following)$/'], { cross: true }), path: () => '/posts/u/nao-existe/followers' },
  post('/settings/push/subscribe', ['/settings/push/subscribe'], { body: () => ({ endpoint: 'x' }) }),
  post('/settings/push/remove', ['/settings/push/remove'], { body: f => ({ id: f.fake }) }),
  // Fluxo único: sem canais é 400 para qualquer um; cada canal passa pela própria rota, com as mesmas autorizações (stream-mux.test.ts).
  get('/mux/events', ['/mux/events'], { cls: 'public', anon: 400 }),
  get('/notices', ['/notices']),
  // Fase 8: painel de integrações (permissões por dispositivo, pausa, revogação)
  // Aparelhos ligados (vínculo celular x computador)
  get('/settings/phones', ['/settings/phones', '^/settings/phones/']),
  get('/settings/phones/status', ['/settings/phones/status']),
  post('/settings/phones/code', ['/settings/phones/code'], { body: f => ({ device: f.fake }) }),
  post('/settings/phones/decide', ['/settings/phones/decide'], { body: f => ({ id: f.fake, decision: 'allow' }) }),
  post('/settings/phones/revoke', ['/settings/phones/revoke'], { body: f => ({ id: f.fake }) }),
  // Sem sessão, o link aberto no celular leva ao login.
  get('/link', ['/link', '^/link/'], { cls: 'public', anon: 303, alsoGet: true }),
  post('/link', [], { body: () => ({ code: 'AAAAAAAA', label: 'x' }), alsoGet: true }),
  get('/link/status', ['/link/status']),
  post('/link/open', ['/link/open'], { body: f => ({ workspace: f.fake }) }),
  get('/settings/integrations', ['/settings/integrations', '^/settings/integrations/']),
  post('/settings/integrations/permissions', ['/settings/integrations/permissions'], { body: f => ({ id: f.fake, generate: '1' }) }),
  post('/settings/integrations/pause', ['/settings/integrations/pause'], { body: f => ({ id: f.fake, mode: 'pause' }) }),
  post('/settings/integrations/revoke', ['/settings/integrations/revoke'], { body: f => ({ id: f.fake }) }),
  post('/settings/alerts/seen', ['/settings/alerts/seen'], { body: () => ({ id: 'all' }) }),
  post('/settings/alerts/not-me', ['/settings/alerts/not-me'], { body: () => ({ id: '999999999' }) }),
  post('/settings/privacy/emergency', [], { alsoGet: true, body: () => ({ phrase: 'REVOGAR TODAS', password: 'senha-errada-123', code: '000000' }) }),
  post('/settings/recovery', ['/settings/recovery'], { body: () => ({ password: 'senha-errada-123' }) }),
  post('/settings/recovery/confirm', ['/settings/recovery/confirm'], { body: f => ({ id: f.fake, saved: 'on' }) }),
  post('/settings/recovery/download', ['/settings/recovery/download'], { body: () => ({ key: 'x' }) }),
  post('/settings/recovery/cancel', ['/settings/recovery/cancel']),
  post('/settings/2fa/start', ['/settings/2fa/start'], { body: () => ({ password: 'senha-errada-123' }) }),
  post('/settings/2fa/confirm', ['/settings/2fa/confirm'], { body: () => ({ code: '000000' }) }),
  post('/settings/2fa/recovery', ['/settings/2fa/recovery'], { body: () => ({ password: 'senha-errada-123' }) }),
  post('/settings/2fa/disable', ['/settings/2fa/disable'], { body: () => ({ password: 'senha-errada-123' }) }),
  post('/settings/trusted/remove', ['/settings/trusted/remove'], { body: f => ({ id: f.fake }) }),
  post('/settings/trusted/remove-all', ['/settings/trusted/remove-all']),
  post('/settings/sessions/revoke-others', ['/settings/sessions/revoke-others']),
  // Ligação de voz (docs/LIGACAO.md): só quem escreve no workspace; as operações por participante exigem ser o próprio participante.
  { ...get('/call/room', ['/call/room']), path: f => `/call/room?workspace=${f.ws}&channel=${f.channel}`, need: 'write', cross: true },
  { ...get('/call/events', ['/call/events']), path: f => `/call/events?workspace=${f.ws}&channel=${f.channel}`, need: 'write', cross: true, sse: true },
  { ...post('/call/join', ['/call/join']), path: f => `/call/join?workspace=${f.ws}`, need: 'write', cross: true, body: f => ({ channel: f.channel }) },
  { ...post('/call/decline', ['/call/decline']), path: f => `/call/decline?workspace=${f.ws}`, need: 'write', cross: true, body: f => ({ conversation: f.conversation }) },
  ...(['signal', 'mute', 'alive', 'leave'] as const).map(verb => ({ ...post(`/call/${verb}`, [`/call/${verb}`]),
    // "alive" responde só o motivo ({"gone":"unknown"}) para um participante que não existe; não há conteúdo a vazar.
    cross: verb !== 'alive', need: verb === 'alive' ? undefined : 'write' as const, body: () => ({ peer: 'x'.repeat(22), to: 'y'.repeat(22) }) })),
  get('/dashboard', ['/dashboard']), post('/dashboard/read', ['/dashboard/read']),
  // Foto de perfil: o envio é multipart (tests/photos.test.ts); sem foto ou sem permissão, 404.
  { ...get('', ['re:/^\\/avatars\\/([0-9a-f-]{36})(\\/animated)?$/']), path: f => `/avatars/${f.fake}` },
  post('/profile/photo', ['/profile/photo'], { body: () => ({}) }), post('/profile/photo/remove', ['/profile/photo/remove'], { body: () => ({}) }),
  get('/profile', ['/profile']), post('/profile', [], { body: f => ({ username: '', name: 'A', visible: f.fake }), alsoGet: true }),
  // Workspaces, acesso, convites
  get('/workspaces', ['/workspaces']), post('/workspaces/create', ['/workspaces/create'], { body: () => ({ name: 'Novo' }) }),
  post('/workspaces/select', ['/workspaces/select'], { body: f => ({ workspace: f.ws }), cross: true }),
  post('/workspaces/leave', ['/workspaces/leave'], { workspace: true }),
  post('/invites/accept', ['/invites/accept'], { body: () => ({ code: 'x'.repeat(43) }) }),
  get('/access', ['/access', '^/access/'], { need: 'members', workspace: true }),
  post('/access/role', ['/access/role'], { need: 'members', workspace: true, cross: true, body: f => ({ id: f.aId, role: 'member' }) }),
  post('/access/invites', ['/access/invites'], { need: 'members', workspace: true, body: () => ({ role: 'guest' }) }),
  post('/access/revoke-invite', ['/access/revoke-invite'], { need: 'members', workspace: true, cross: true, body: f => ({ id: f.invite }) }),
  post('/access/revoke-member', ['/access/revoke-member'], { need: 'members', workspace: true, cross: true, body: f => ({ id: f.bId }) }),
  // Painel do controlador do workspace (LGPD fase 4): só o dono (manage); administrador, membro e convidado recebem 404
  get('/workspace-privacy', ['/workspace-privacy', '^/workspace-privacy/'], { need: 'manage', workspace: true }),
  { ...post('', ['re:/^\\/workspace-privacy\\/(retention|two-factor|export|ai)$/']), path: () => '/workspace-privacy/retention', need: 'manage', workspace: true,
    body: () => ({ password: 'senha-errada-123', days: '90' }) },
  { ...post('', []), path: () => '/workspace-privacy/two-factor', need: 'manage', workspace: true, body: () => ({ password: 'senha-errada-123', mode: 'on' }) },
  { ...post('', []), path: () => '/workspace-privacy/ai', need: 'manage', workspace: true, body: () => ({ password: 'senha-errada-123', enabled: '0' }) },
  { ...post('', []), path: () => '/workspace-privacy/export', need: 'manage', workspace: true, body: () => ({ password: 'senha-errada-123' }) },
  // Fase 5: incidentes do workspace e avisos ao controlador (só o dono), relatório, validade de convidados e declaração de idade
  get('/workspace-privacy/report', ['/workspace-privacy/report'], { need: 'manage', workspace: true }),
  { ...get('', ['re:/^\\/workspace-privacy\\/incidents(?:\\/(INC-[0-9]{4}-[A-Z0-9]{8})(?:\\/(classify|impact|risk|containment|decide|communicated|note|close|export))?)?$/']),
    path: () => '/workspace-privacy/incidents', need: 'manage', workspace: true },
  { ...post('', ['re:/^\\/workspace-privacy\\/notices\\/(INC-[0-9]{4}-[A-Z0-9]{8})\\/ack$/']), path: () => '/workspace-privacy/notices/INC-2026-AAAAAAAA/ack', need: 'manage', workspace: true },
  post('/access/guest-expiry', ['/access/guest-expiry'], { need: 'members', workspace: true, cross: true, body: f => ({ id: f.aId, days: '3' }) }),
  get('/age', ['/age']), post('/age', [], { body: () => ({}), alsoGet: true }),
  // Canais, threads, DM
  { ...get('/', []), path: f => `/?channel=${f.channel}`, cross: true, workspace: true },
  post('/channels', ['/channels'], { need: 'channels', workspace: true, body: () => ({ name: 'novo' }) }),
  { ...post('/messages', ['/messages']), need: 'write', workspace: true, cross: true, body: f => ({ channel: f.channel, body: 'olá' }) },
  { ...post('/messages/edit', ['/messages/edit']), need: 'write', workspace: true, cross: true, body: f => ({ kind: 'channel', id: f.message, body: 'editada' }) },
  { ...post('/messages/react', ['/messages/react']), need: 'write', workspace: true, cross: true, body: f => ({ kind: 'channel', id: f.message, code: 'up' }) },
  { ...post('/messages/pin', ['/messages/pin']), need: 'channels', workspace: true, cross: true, body: f => ({ id: f.message, pin: '1' }) },
  { ...post('/messages/delete', ['/messages/delete']), need: 'write', workspace: true, cross: true, body: f => ({ kind: 'channel', id: f.message }) },
  { ...get('/threads', ['/threads', '^/threads/']), path: f => `/threads?channel=${f.channel}&message=${f.message}`, cross: true, workspace: true },
  { ...post('/threads/reply', ['/threads/reply']), path: f => `/threads/reply?channel=${f.channel}&message=${f.message}`, need: 'write', cross: true,
    workspace: true, body: () => ({ body: 'resposta' }) },
  { ...get('/threads/events', ['/threads/events']), path: f => `/threads/events?channel=${f.channel}&message=${f.message}`, cross: true, workspace: true, sse: true },
  { ...get('/events', ['/events']), path: f => `/events?channel=${f.channel}`, cross: true, workspace: true, sse: true },
  { ...get('/search', ['/search']), path: () => '/search?q=ol%C3%A1', workspace: true },
  get('/direct', ['/direct', '^/direct/'], { need: 'write', workspace: true }),
  post('/direct/start', ['/direct/start'], { need: 'write', workspace: true, cross: true, body: f => ({ peer: f.bId }) }),
  post('/typing', ['/typing'], { need: 'write', workspace: true, cross: true, body: f => ({ kind: 'channel', target: f.channel }) }),
  post('/direct/send', ['/direct/send'], { need: 'write', workspace: true, cross: true, body: f => ({ conversation: f.conversation, body: 'oi' }) }),
  { ...get('/direct/events', ['/direct/events']), path: f => `/direct/events?conversation=${f.conversation}`, need: 'write', cross: true, workspace: true, sse: true },
  // Bridge pela interface (somente quem gerencia)
  get('/agent', ['/agent', '^/agent/'], { need: 'manage', workspace: true }),
  get('/agent/limits', ['/agent/limits'], { need: 'manage', workspace: true }),
  { ...get('/agent/limits/events', ['/agent/limits/events'], { need: 'manage', workspace: true, sse: true }), path: () => '/agent/limits/events?after=0' },
  post('/agent/read', ['/agent/read'], { need: 'manage', workspace: true, body: f => ({ id: f.fake }) }),
  post('/agent/start', ['/agent/start'], { need: 'manage', workspace: true, body: f => ({ device: f.fake, model: 'x', text: 'x' }) }),
  post('/agent/cancel', ['/agent/cancel'], { need: 'manage', workspace: true, body: f => ({ id: f.fake }) }),
  get('/agent/events', ['/agent/events'], { need: 'manage', workspace: true, sse: true }),
  get('/agent/chats', ['/agent/chats'], { need: 'manage', workspace: true }),
  post('/agent/history', ['/agent/history'], { need: 'manage', workspace: true, body: f => ({ chat: f.fake, days: '7' }) }),
  get('/remote', ['/remote', '^/remote/'], { need: 'manage', workspace: true }),
  post('/remote/start', ['/remote/start'], { need: 'manage', workspace: true, body: f => ({ device: f.fake }) }),
  post('/remote/cancel', ['/remote/cancel'], { need: 'manage', workspace: true, body: f => ({ id: f.fake }) }),
  get('/remote/events', ['/remote/events'], { need: 'manage', workspace: true, sse: true }),
  get('/devices', ['/devices', '^/devices/'], { need: 'manage', workspace: true }),
  post('/devices/pair-state', ['/devices/pair-state'], { need: 'manage', workspace: true }),
  post('/devices/pair', ['/devices/pair'], { need: 'manage', workspace: true, body: () => ({ password: 'test-only-passphrase' }) }),
  post('/devices/status', ['/devices/status'], { need: 'manage', workspace: true, body: f => ({ id: f.fake }) }),
  post('/devices/cancel-request', ['/devices/cancel-request'], { need: 'manage', workspace: true, body: f => ({ id: f.fake }) }),
  post('/devices/revoke', ['/devices/revoke'], { need: 'manage', workspace: true, body: f => ({ id: f.fake }) }),
  // Feed RSS
  get('/feed', ['/feed', '^/feed/'], { alsoGet: true }),
  post('/feed', [], { body: () => ({ rss: '<rss version="2.0"><channel></channel></rss>' }), alsoGet: true }),
  get('/feed/favorites.json', ['/feed/favorites.json']),
  post('/feed/sources', ['/feed/sources'], { body: () => ({ name: 'Fonte', category: 'x' }) }),
  post('/feed/remove-source', ['/feed/remove-source'], { cross: true, body: f => ({ id: f.source }) }),
  post('/feed/favorite', ['/feed/favorite'], { body: () => ({ url: 'https://example.test/a', favorite: '1' }) }),
  // Posts
  get('/posts', ['/posts', '^/posts/'], { alsoGet: true }),
  post('/posts', [], { body: () => ({ topic: 'ia', body: 'texto', language: '', code: '' }), alsoGet: true }),
  get('/posts/profile', ['/posts/profile']), post('/posts/profile', [], { body: () => ({ headline: 'Dev', bio: 'Bio', language: 'rust' }), alsoGet: true }),
  { ...get('/posts/u/x', ['re:/^\\/posts\\/u\\/([a-z][a-z0-9_-]{2,29})$/']), path: () => '/posts/u/dev-zzzzzzzzzzz' },
  get('/posts/saved', ['/posts/saved']), get('/posts/people', ['/posts/people']), get('/posts/moderation', ['/posts/moderation']),
  post('/posts/follow', ['/posts/follow'], { body: f => ({ account: f.aId, action: 'follow' }) }),
  { ...get('/posts/1', ['re:/^\\/posts\\/(\\d{1,18})$/']), path: f => `/posts/${f.post}` },
  ...(['like', 'unlike', 'save', 'unsave', 'report', 'comments', 'react'] as const).map(verb => ({
    ...post('', verb === 'like' ? ['re:/^\\/posts\\/(\\d{1,18})\\/(like|unlike|save|unsave|report|remove|comments|react|edit)$/'] : []),
    path: (f: Fixtures) => `/posts/${f.post}/${verb}`, body: () => ({ reason: 'spam', body: 'comentário', code: 'heart' })
  })),
  { ...post('', []), path: f => `/posts/${f.post}/edit`, cross: true, body: () => ({ topic: 'ia', body: 'editado', language: '', code: '' }) },
  { ...post('', []), path: f => `/posts/${f.post}/remove`, cross: true },
  { ...post('', ['re:/^\\/posts\\/comments\\/(\\d{1,18})\\/remove$/']), path: f => `/posts/comments/${f.comment}/remove`, cross: true },
  { ...post('', ['re:/^\\/posts\\/moderation\\/([0-9a-f-]{36})$/']), path: f => `/posts/moderation/${f.fake}`, body: () => ({ decision: 'dismiss' }) },
  { ...post('', ['re:/^\\/posts\\/moderation\\/profile\\/([0-9a-f-]{36})$/']), path: f => `/posts/moderation/profile/${f.fake}`, body: () => ({ decision: 'dismiss' }) },
  { ...post('', ['re:/^\\/posts\\/profile\\/notices\\/([0-9a-f-]{36})\\/appeal$/']), path: f => `/posts/profile/notices/${f.fake}/appeal`, body: () => ({ text: 'Peço revisão desta decisão.' }) },
  { ...post('', ['re:/^\\/posts\\/moderation\\/appeal\\/([0-9a-f-]{36})$/']), path: f => `/posts/moderation/appeal/${f.fake}`, body: () => ({ decision: 'uphold' }) },
  { ...post('', ['re:/^\\/posts\\/u\\/([a-z][a-z0-9_-]{2,29})\\/report$/']), path: () => '/posts/u/dev-zzzzzzzzzzz/report', body: () => ({ reason: 'spam' }) },
  { ...get('/posts/events', ['/posts/events'], { sse: true }), path: () => '/posts/events?after=0' },
  { ...get('', ['re:/^\\/posts\\/images\\/([0-9a-f-]{36})$/']), path: f => `/posts/images/${f.fake}` },
  { ...post('', ['re:/^\\/posts\\/comments\\/(\\d{1,18})\\/(edit|report)$/']), path: f => `/posts/comments/${f.comment}/edit`, cross: true, body: () => ({ body: 'editado' }) },
  { ...post('', []), path: f => `/posts/comments/${f.comment}/report`, body: () => ({ reason: 'spam' }) },
  // Skills
  get('/skills', ['/skills', '^/skills/'], { alsoGet: true }),
  post('/skills', [], { body: () => ({ license: 'MIT', target: 'claude', visibility: 'private', skill_md: skillMarkdown }), alsoGet: true }),
  get('/skills/new', ['/skills/new']), get('/skills/moderation', ['/skills/moderation']),
  { ...post('', ['re:/^\\/skills\\/moderation\\/([0-9a-f-]{36})$/']), path: f => `/skills/moderation/${f.fake}`, body: () => ({ decision: 'dismiss' }) },
  { ...get('', ['re:/^\\/skills\\/([0-9a-f-]{36})(?:\\/(versions|visibility|remove|report|diff|v\\/(\\d{1,6})(?:\\/(manifest\\.json)|\\/raw\\/(.+))?))?$/']),
    path: f => `/skills/${f.skill}`, cross: true, alsoGet: true },
  ...['v/1', 'v/1/manifest.json', 'v/1/raw/SKILL.md', 'diff?from=1&to=1'].map(part => ({ ...get('', []), path: (f: Fixtures) => `/skills/${f.skill}/${part}`, cross: true })),
  ...(['versions', 'visibility', 'remove', 'report'] as const).map(part => ({ ...post('', []), path: (f: Fixtures) => `/skills/${f.skill}/${part}`,
    cross: true, alsoGet: true, body: () => ({ visibility: 'public', reason: 'spam', license: 'MIT', target: 'claude', skill_md: skillMarkdown }) })),
  // Comunidades
  get('/communities', ['/communities', '^/communities/'], { alsoGet: true }),
  post('/communities', [], { body: () => ({ name: 'Outra', topic: 't', language: 'l', locale: 'p', description: '', visibility: 'approval' }), alsoGet: true }),
  get('/community-blocks', ['/community-blocks'], { alsoGet: true }),
  post('/community-blocks', [], { body: f => ({ account: f.aId, action: 'block' }), alsoGet: true }),
  { ...get('', ['re:/^\\/communities\\/([0-9a-f-]{36}|[a-z0-9-]{2,48})(?:\\/(.*))?$/']), path: f => `/communities/${f.community}`, alsoGet: true },
  ...['members', 'moderation'].map(part => ({ ...get('', part === 'members' ? ['rest:members'] : ['rest:moderation']), path: (f: Fixtures) => `/communities/${f.community}/${part}`, cross: true })),
  { ...get('', ['re:/^rooms\\/([0-9a-f-]{36})(\\/events)?$/', 'rest:rooms']), path: f => `/communities/${f.community}/rooms/${f.room}`, cross: true },
  { ...get('', []), path: f => `/communities/${f.community}/rooms/${f.room}/events`, cross: true, sse: true },
  ...(['join', 'leave', 'visibility', 'reports', 'rooms', 'moderation'] as const).map(part => ({
    ...post('', part === 'join' ? ['rest:join'] : part === 'leave' ? ['rest:leave'] : part === 'reports' ? ['rest:reports'] : []),
    path: (f: Fixtures) => `/communities/${f.community}/${part}`, alsoGet: part === 'moderation',
    cross: part === 'visibility' || part === 'rooms' || part === 'moderation',
    body: (f: Fixtures) => ({ visibility: 'public', name: 'sala', target: f.fake, action: 'mute', message: '1', reason: 'spam' })
  })),
  { ...post('', ['re:/^reports\\/([0-9a-f-]{36})\\/decision$/']), path: f => `/communities/${f.community}/reports/${f.fake}/decision`, cross: true, crossAlso: [409],
    body: () => ({ decision: 'dismiss' }) },
  { ...post('', ['rest:reactions']), path: f => `/communities/${f.community}/reactions`, cross: true, body: () => ({ kind: 'message', id: '1', code: 'up' }) },
  { ...post('', ['re:/^messages\\/(\\d{1,18})\\/remove$/']), path: f => `/communities/${f.community}/messages/1/remove`, cross: true },
  { ...post('', ['re:/^rooms\\/([0-9a-f-]{36})\\/typing$/']), path: f => `/communities/${f.community}/rooms/${f.room}/typing`, cross: true },
  { ...get('', ['re:/^rooms\\/([0-9a-f-]{36})\\/threads\\/(\\d{1,18})(\\/events)?$/']), path: f => `/communities/${f.community}/rooms/${f.room}/threads/1`, cross: true },
  { ...post('', ['re:/^rooms\\/([0-9a-f-]{36})\\/pins$/']), path: f => `/communities/${f.community}/rooms/${f.room}/pins`, cross: true, body: () => ({ message: '1', pin: '1' }) },
  { ...get('', []), path: f => `/communities/${f.community}/rooms/${f.room}/threads/1/events`, cross: true, sse: true },
  { ...post('', ['re:/^rooms\\/([0-9a-f-]{36})\\/threads\\/(\\d{1,18})\\/typing$/']), path: f => `/communities/${f.community}/rooms/${f.room}/threads/1/typing`, cross: true },
  { ...post('', ['re:/^rooms\\/([0-9a-f-]{36})\\/threads\\/(\\d{1,18})\\/replies$/']), path: f => `/communities/${f.community}/rooms/${f.room}/threads/1/replies`, cross: true,
    body: () => ({ body: 'oi' }) },
  { ...post('', ['re:/^replies\\/(\\d{1,18})\\/(edit|remove)$/']), path: f => `/communities/${f.community}/replies/1/edit`, cross: true, body: () => ({ body: 'oi' }) },
  { ...post('', []), path: f => `/communities/${f.community}/replies/1/remove`, cross: true },
  { ...post('', ['re:/^rooms\\/([0-9a-f-]{36})\\/messages$/']), path: f => `/communities/${f.community}/rooms/${f.room}/messages`, cross: true,
    body: () => ({ body: 'oi' }) }
];

// Coberturas implícitas: literais que só existem como prefixo ou ramo interno dentro de um bloco já classificado.
const implicit = new Set([
  '/', '/posts', '/skills', '/communities', '/feed', '/threads', '/direct', '/access', '/agent', '/remote', '/devices', '/settings', '/profile',
  '/login', '/register', '/logout', '/workspaces', '/events', '/channels', '/messages'
]);

/** Extrai os literais de roteamento de server.ts: caminhos, prefixos, sufixos, ramos `rest ===` e regexes de rota. */
export function scanRoutes(source: string) {
  const found = new Set<string>();
  for (const raw of source.split('\n')) {
    let line = raw.trim();
    if (line.startsWith('//') || !(/\b(?:path|rest)\b/.test(line) || /\/api\/bridge\//.test(line) || /^\['\//.test(line))) continue;
    if (/^(?:const|let) \w+ = \w+\.get\(/.test(line)) continue;
    for (const m of line.matchAll(/\.match\((\/\^.*?\$\/)\)/g)) found.add('re:' + m[1]);
    line = line.replace(/\.match\(\/\^.*?\$\/\)/g, '');
    for (const m of line.matchAll(/\brest\s*===\s*'([^']*)'/g)) found.add('rest:' + m[1]);
    for (const m of line.matchAll(/\.startsWith\('([^']*)'\)/g)) found.add('^' + m[1]);
    for (const m of line.matchAll(/\.endsWith\('([^']*)'\)/g)) found.add('~' + m[1]);
    line = line.replace(/\.(?:startsWith|endsWith)\('[^']*'\)/g, '');
    for (const m of line.matchAll(/'(\/[^']*)'/g)) found.add(m[1]);
  }
  return found;
}

const source = readFileSync(new URL('../apps/web/src/server.ts', import.meta.url), 'utf8');
const scanned = scanRoutes(source);
const declared = new Set(ROUTES.flatMap(entry => entry.covers));
const suffixes = ['/limit', '/next', '/state', '/grant', '/dispatch', '/pair', '/decide', '/status', '/events'];
const internal = new Set([...suffixes.map(suffix => '~' + suffix), 'rest:diff', 'rest:remove', 'rest:report', 'rest:versions', 'rest:visibility',
  'rest:moderation', 'rest:rooms', 'rest:members', 'rest:join', 'rest:leave', 'rest:reports', 'rest:reactions']);

test('todo literal de rota do server.ts está classificado na matriz (e a matriz não cita rota que sumiu)', () => {
  const unclassified = [...scanned].filter(token => !declared.has(token) && !implicit.has(token) && !internal.has(token) && !token.startsWith('^'));
  assert.deepEqual(unclassified, [], 'Rota nova no server.ts sem classe em tests/route-matrix.test.ts (public|session|bridge|mobile|desktop)');
  const gone = [...declared].filter(token => !scanned.has(token) && !token.startsWith('^'));
  assert.deepEqual(gone, [], 'Matriz cita rota que não existe mais no server.ts');
  const prefixes = [...scanned].filter(token => token.startsWith('^')).map(token => token.slice(1)).sort();
  assert.deepEqual(prefixes, ['/access/', '/agent/', '/communities/', '/devices/', '/direct/', '/feed/', '/link/', '/posts/', '/privacidade/', '/remote/', '/settings/integrations/', '/settings/phones/', '/settings/privacy/', '/skills/', '/threads/', '/workspace-privacy/'],
    'Prefixo novo no server.ts: classifique o bloco');
  for (const token of [...declared].filter(token => token.startsWith('^'))) assert.ok(scanned.has(token), token);
});

test('o escaneamento acha as rotas conhecidas e ignora comentários', () => {
  const found = scanRoutes("// path === '/oculta'\nif (path === '/a') {}\nif (path.startsWith('/b/')) {}\nconst m = path.match(/^\\/c\\/(\\d+)$/);");
  assert.deepEqual([...found].sort(), ['/a', '^/b/', 're:/^\\/c\\/(\\d+)$/']);
});

// ---------------------------------------------------------------------------------------------------------------------
let db: Database;
let base = '';
let origin = '';
let close = async () => {};
let f: Fixtures;
const statuses: number[] = [];

async function call(method: string, path: string, options: { cookie?: string; origin?: string | null; body?: Record<string, string>; bearer?: string } = {}) {
  const headers: Record<string, string> = {};
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.origin !== null) headers.Origin = options.origin ?? origin;
  if (options.bearer) headers.Authorization = 'Bearer ' + options.bearer;
  let body: URLSearchParams | undefined;
  if (method === 'POST') {
    body = new URLSearchParams(options.body ?? {});
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
  }
  const response = await fetch(base + path, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(8000) });
  const text = await response.text();
  statuses.push(response.status);
  assert.ok(response.status < 500, `${method} ${path} respondeu ${response.status}`);
  return { status: response.status, text, location: response.headers.get('location') ?? '' };
}

before(async () => {
  db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  base = `http://127.0.0.1:${address.port}`;
  origin = base;
  close = async () => { server.close(); server.closeAllConnections(); await db.close(); };
  const register = async (name: string) => {
    const response = await call('POST', '/register', { body: { name, email: `${name.toLowerCase()}@matrix.test`, age: '1', password: 'test-only-passphrase' } });
    assert.equal(response.status, 303);
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [`${name.toLowerCase()}@matrix.test`]);
    const cookie = (await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ email: `${name.toLowerCase()}@matrix.test`, password: 'test-only-passphrase' }) })).headers.get('set-cookie')!.split(';')[0];
    return { cookie, id: row.id };
  };
  const a = await register('Dona');
  const b = await register('Convidado');
  const c = await register('Intrusa');
  const d = await register('Visitante');
  const { rows: [workspace] } = await db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [a.id]);
  const { rows: [channel] } = await db.query<{ id: string }>('SELECT id FROM channel WHERE workspace_id=$1 ORDER BY (name = $2) DESC, id LIMIT 1', [workspace.id, 'geral']);
  // B (membro) e D (convidado) entram no workspace de A pelo fluxo real de convite e o selecionam.
  const join = async (account: { cookie: string }, role: string) => {
    const invited = await call('POST', `/access/invites?workspace=${workspace.id}`, { cookie: a.cookie, body: { role } });
    const code = /name="invite-code" readonly value="([\w-]{43})"/.exec(invited.text)?.[1];
    assert.ok(code, 'código do convite');
    assert.equal((await call('POST', '/invites/accept', { cookie: account.cookie, body: { code } })).status, 303);
    assert.equal((await call('POST', '/workspaces/select', { cookie: account.cookie, body: { workspace: workspace.id } })).status, 303);
  };
  await join(b, 'member');
  await join(d, 'guest');
  // Conteúdo de A
  await db.query('INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,$3)', [channel.id, a.id, secret]);
  const { rows: [message] } = await db.query<{ id: string }>('SELECT id::text FROM message WHERE channel_id=$1 ORDER BY id DESC LIMIT 1', [channel.id]);
  // DM entre A e B exige B com escrita: promove B a membro só para criar a conversa e volta a convidado.
  const started = await call('POST', `/direct/start?workspace=${workspace.id}`, { cookie: a.cookie, body: { peer: b.id } });
  const conversation = /conversation=([0-9a-f-]{36})/.exec(started.location)?.[1];
  assert.ok(conversation, 'conversa direta');
  assert.equal((await call('POST', `/direct/send?workspace=${workspace.id}`, { cookie: a.cookie, body: { conversation, body: secret } })).status, 303);
  const created = await call('POST', '/communities', { cookie: a.cookie, body: { name: 'Fechada', topic: 't', language: 'l', locale: 'p', description: secret, visibility: 'approval' } });
  const community = created.location.split('/').at(-1)!;
  const { rows: [room] } = await db.query<{ id: string }>('SELECT id FROM community_room WHERE community_id=$1 LIMIT 1', [community]);
  assert.equal((await call('POST', `/communities/${community}/rooms/${room.id}/messages`, { cookie: a.cookie, body: { body: secret } })).status, 303);
  assert.equal((await call('POST', '/posts', { cookie: a.cookie, body: { topic: 'ia', body: secret, language: '', code: '' } })).status, 303);
  const { rows: [postRow] } = await db.query<{ id: string }>('SELECT id::text FROM post WHERE author_id=$1 LIMIT 1', [a.id]);
  assert.equal((await call('POST', `/posts/${postRow.id}/comments`, { cookie: a.cookie, body: { body: secret } })).status, 303);
  const { rows: [commentRow] } = await db.query<{ id: string }>('SELECT id::text FROM post_comment WHERE author_id=$1 LIMIT 1', [a.id]);
  const skillCreated = await call('POST', '/skills', { cookie: a.cookie, body: { license: 'MIT', target: 'claude', visibility: 'private', skill_md: skillMarkdown + secret } });
  assert.equal(skillCreated.status, 303);
  const skill = skillCreated.location.split('/').at(-1)!;
  assert.equal((await call('POST', '/feed/sources', { cookie: a.cookie, body: { name: secret, category: 'x' } })).status, 303);
  const { rows: [source] } = await db.query<{ id: string }>('SELECT id FROM feed_source WHERE account_id=$1 LIMIT 1', [a.id]);
  const { rows: [invite] } = await db.query<{ id: string }>('SELECT id FROM invitation WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 1', [workspace.id]);
  f = { A: a.cookie, B: b.cookie, C: c.cookie, D: d.cookie, ws: workspace.id, aId: a.id, bId: b.id, channel: channel.id, message: message.id, conversation, community,
    room: room.id, post: postRow.id, comment: commentRow.id, skill, source: source.id, invite: invite.id, fake: '00000000-0000-4000-8000-000000000000' };
});
after(async () => { await close(); });

const label = (entry: Entry) => `${entry.cls.padEnd(7)} ${entry.method.padEnd(4)} ${entry.path({ ...({} as Fixtures), ...Object.fromEntries(
  ['A', 'B', 'C', 'D', 'ws', 'aId', 'bId', 'channel', 'message', 'conversation', 'community', 'room', 'post', 'comment', 'skill', 'source', 'invite', 'fake']
    .map(key => [key, ':' + key])) } as Fixtures)}`;

const wrongOrigins = ['https://evil.test', 'null', ''];

for (const entry of ROUTES) {
  test(label(entry), { timeout: 60000 }, async () => {
    const path = entry.path(f);
    const body = entry.body?.(f);
    const secretLeak = (text: string) => assert.ok(!text.includes(secret), `${path}: vazou conteúdo de outra conta`);

    // 1. Sem sessão
    if (entry.cls === 'public') {
      const result = await call(entry.method, path, { body, cookie: '' });
      if (entry.method === 'GET') assert.equal(result.status, entry.anon ?? 200, path);
      else assert.equal(result.status, entry.anon, path);
    } else if (entry.cls === 'bridge') {
      const result = await call('POST', path, { origin: null, body });
      assert.ok([400, 401, 404, 429].includes(result.status), `${path} sem credencial: ${result.status}`);
      const bad = await call('POST', path, { origin: null, body, bearer: 'x'.repeat(43) });
      assert.ok([400, 401, 404, 429].includes(bad.status), `${path} credencial inválida: ${bad.status}`);
      const wrongMethod = await call('GET', path);
      assert.ok([401, 404, 405].includes(wrongMethod.status), `GET ${path}: ${wrongMethod.status}`);
      return;
    } else {
      const result = await call(entry.method, path, { body });
      if (entry.method === 'GET' && path.split('?')[0] === '/') assert.equal(result.location, '/login');
      else assert.equal(result.status, 401, `${entry.method} ${path} sem sessão`);
    }

    // 2. POST com Origin errado ou ausente: 403 antes de qualquer outra coisa (com e sem sessão)
    if (entry.method === 'POST') {
      for (const cookie of ['', f.A]) {
        for (const wrong of wrongOrigins) {
          const result = await call('POST', path, { body, cookie, origin: wrong === '' ? null : wrong });
          assert.equal(result.status, 403, `${path} origem ${wrong || 'ausente'} ${cookie ? 'com' : 'sem'} sessão`);
        }
      }
    }

    // 3. Método errado: DELETE sem efeito algum
    const anonDelete = await call('DELETE', path, { origin: null });
    assert.ok([401, 404, 405].includes(anonDelete.status), `DELETE ${path} anônimo: ${anonDelete.status}`);
    if (entry.cls === 'session') {
      const sessionDelete = await call('DELETE', path, { cookie: f.A });
      assert.ok([404, 405].includes(sessionDelete.status), `DELETE ${path}: ${sessionDelete.status}`);
      if (entry.method === 'POST' && !entry.alsoGet && !path.startsWith('/threads/reply') && !path.startsWith('/direct/send')) {
        const swapped = await call('GET', path, { cookie: f.A });
        assert.ok([404, 405].includes(swapped.status), `GET ${path} em rota de escrita: ${swapped.status}`);
      }
      if (entry.method === 'GET') {
        const swapped = await call('PUT', path, { cookie: f.A });
        assert.ok([404, 405].includes(swapped.status), `PUT ${path}: ${swapped.status}`);
      }
    }
    if (entry.cls !== 'session') return;

    // 4. Outra conta sobre recurso alheio
    if (entry.cross) {
      const result = await call(entry.method, path, { cookie: f.C, body });
      secretLeak(result.text);
      assert.ok([403, 404, ...(entry.crossAlso ?? [])].includes(result.status), `${entry.method} ${path} por outra conta: ${result.status}`);
    }
    if (entry.workspace) {
      const separator = path.includes('?') ? '&' : '?';
      const result = await call(entry.method, `${path}${separator}workspace=${f.ws}`, { cookie: f.C, body });
      assert.equal(result.status, 404, `${path} com ?workspace= de outra conta`);
      secretLeak(result.text);
    }

    // 5. Papel: convidado (guest) em workspace alheio
    if (entry.need && !entry.sse) {
      const result = await call(entry.method, path, { cookie: f.D, body });
      assert.ok([403, 404].includes(result.status), `${entry.method} ${path} como guest: ${result.status}`);
      secretLeak(result.text);
    }
  });
}

test('matriz: nenhuma resposta 5xx e a cobertura mínima foi exercitada', () => {
  assert.ok(statuses.length > 800, `requisições: ${statuses.length}`);
  assert.equal(statuses.filter(status => status >= 500).length, 0);
  const classes = new Set(ROUTES.map(entry => entry.cls));
  for (const cls of ['public', 'session', 'bridge'] as const) assert.ok(classes.has(cls), cls);
  assert.ok(ROUTES.length >= 130, `rotas: ${ROUTES.length}`);
});

test('controle positivo: a dona vê o próprio conteúdo nas páginas que a matriz nega a outras contas', async () => {
  const pages = [`/?channel=${f.channel}`, `/threads?channel=${f.channel}&message=${f.message}`, `/direct?conversation=${f.conversation}&workspace=${f.ws}`,
    `/communities/${f.community}/rooms/${f.room}`, `/skills/${f.skill}`, `/skills/${f.skill}/v/1/raw/SKILL.md`, `/posts/${f.post}`];
  for (const path of pages) {
    const result = await call('GET', path, { cookie: f.A });
    assert.equal(result.status, 200, path);
    assert.ok(result.text.includes(secret) || path.includes('/threads') || path.includes('/skills/'), path);
  }
  assert.ok((await call('GET', `/skills/${f.skill}/v/1/raw/SKILL.md`, { cookie: f.A })).text.includes(secret));
});

test('convidado vencido (antes da varredura): todas as rotas de workspace negam a leitura, e renovar o prazo devolve', { timeout: 120000 }, async () => {
  // Texto que só existe no canal (o marcador da matriz também está no Feed público, que o convidado continua vendo).
  const inside = 'somente-no-canal-do-workspace';
  await db.query('INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,$3)', [f.channel, f.aId, inside]);
  const channelPage = `/?channel=${f.channel}&workspace=${f.ws}`;
  const before = await call('GET', channelPage, { cookie: f.D });
  assert.equal(before.status, 200);
  assert.ok(before.text.includes(inside));
  const { rows: [guest] } = await db.query<{ id: string }>('SELECT account_id::text AS id FROM membership WHERE workspace_id=$1 AND role=$2', [f.ws, 'guest']);
  await db.query("UPDATE membership SET expires_at = clock_timestamp() - interval '1 second' WHERE account_id = $1", [guest.id]);
  for (const entry of ROUTES.filter(item => item.cls === 'session' && item.workspace)) {
    const path = entry.path(f);
    for (const target of [path, `${path}${path.includes('?') ? '&' : '?'}workspace=${f.ws}`]) {
      const result = await call(entry.method, target, { cookie: f.D, body: entry.body?.(f) });
      // "/" sem ?workspace= de quem perdeu o workspace ativo mostra a lista dos próprios workspaces, sem o canal.
      if (result.status === 200 && /^\/\?channel=[0-9a-f-]+$/.test(target)) assert.ok(!result.text.includes(f.channel), target);
      else assert.ok([403, 404].includes(result.status), `${entry.method} ${target} como convidado vencido: ${result.status}`);
      assert.ok(!result.text.includes(inside), target);
    }
  }
  for (const path of ['/', '/workspaces', '/dashboard', '/settings/privacy', '/notices']) {
    const result = await call('GET', path, { cookie: f.D });
    assert.ok(!result.text.includes(inside), path);
    assert.ok(!result.text.includes(f.channel), path);
  }
  assert.equal((await call('POST', '/workspaces/select', { cookie: f.D, body: { workspace: f.ws } })).status, 404);
  // A linha continua lá para a varredura; um novo prazo devolve o acesso.
  assert.equal((await call('POST', `/access/guest-expiry?workspace=${f.ws}`, { cookie: f.A, body: { id: guest.id, days: '2' } })).status, 303);
  const after = await call('GET', channelPage, { cookie: f.D });
  assert.equal(after.status, 200);
  assert.ok(after.text.includes(inside));
});
