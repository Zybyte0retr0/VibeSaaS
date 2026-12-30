import { callBar, callButton } from './call-views.ts';
import { newSendKey } from './send-key.ts';
import { beforeFor } from './older.ts';
import { dayKey, daySeparator, withDays } from './days.ts';
import { ageStatement, minAge } from './age.ts';
import { exportLabels, exportSections, portableSections } from './account-data.ts';
import { themes, type Theme } from './themes.ts';
import { authorGroup, pageSince } from './live.ts';
import { messageHtml } from './links.ts';
import type { FeedFilter, listFeed } from './feed.ts';
import type { RemoteSession, RemoteState } from './remote-sessions.ts';
import type { BridgeRequest } from './bridge-requests.ts';
import type { Device } from './bridge.ts';
import type { DirectContact } from './direct.ts';
import type { ChannelThread } from './threads.ts';
import { hashToken, permits, type Access, type ListedViewer, type Role, type Viewer } from './auth.ts';
import type { Invite, Member } from './collaboration.ts';
import type { Profile } from './identity.ts';
import { reactionCodes, type Reaction } from './reaction-codes.ts';
import type { Pin } from './pins.ts';
import { stackTables } from './stack-tables.ts';
import { countBadge, muteMark, muteMenu } from './mute-views.ts';
import type { Mute } from './mutes.ts';
import { maxTermLength, minTermLength, type SearchScope } from './message-search.ts';

export type Channel = { id: string; name: string; latest?: string };
export type Message = { id: string; author: string; author_id?: string; body: string; created_at: Date; edited?: boolean; deleted?: boolean; reactions?: Reaction[]; pinned?: boolean; sent?: string | null; saved?: boolean };

const entities: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
};
export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => entities[character]);

export const brand = '<a class="brand" href="/"><span>&gt;_</span>TalkByte</a>';

// Lugar do contador de avisos do Feed. O servidor preenche na resposta; o texto escapado nunca reproduz esta marcação.
export const unreadMarker = '<span class="nav-badge" data-feed-unread hidden></span>';
export const unreadBadge = (count: number) => count > 0 ? `<span class="nav-badge" data-feed-unread>${count >= 100 ? '99+' : count}</span>` : unreadMarker;

export function page(title: string, content: string, script: string | string[] = '') {
  const scripts = [script].flat().filter(Boolean);
  return (theme: Theme) => `<!doctype html>
  <html lang="pt-BR" data-theme="${theme}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="theme-color" content="${themes[theme].canvas}">
    <title>${escapeHtml(title)} · TalkByte</title>
    <link rel="manifest" href="/manifest.webmanifest?theme=${theme}">
    <script src="/appearance.js" data-canvases="${escapeHtml(JSON.stringify(Object.fromEntries(Object.entries(themes).map(([id, item]) => [id, item.canvas]))))}"></script>
    ${theme === 'system' ? `<script src="/system-theme.js" data-light="${themes.light.canvas}" data-dark="${themes.classic.canvas}"></script>` : ''}
    <link rel="icon" href="/pwa/icon-192.png" type="image/png">
    <link rel="apple-touch-icon" href="/pwa/icon-180.png">
    <link rel="stylesheet" href="/style.css">
    <script src="/mux.js" defer></script>
  </head>
  <body>
    <a class="skip-link" href="#main-content">Pular para o conteúdo</a>
    <p class="network-status" data-connection-status role="status"></p>
    ${stackTables(content)}
    <script src="/avatar.js" defer></script>
    <script src="/live.js" defer></script>
    <script src="/panels.js" defer></script>
    <script src="/pwa-client.js" defer></script>${scripts.map(item => `
    <script src="${item}" defer></script>`).join('')}
  </body>
  </html>`;
}

function identityFields(me?: Profile) {
  return `<div class="identity-fields">
    <label>Nome de exibição (apelido)
      <input name="name" autocomplete="nickname" required maxlength="60" value="${escapeHtml(me?.name ?? '')}" aria-describedby="nickname-help">
    </label>
    <small id="nickname-help">Aparece nas conversas e pode se repetir. Evite palavrões e dados de contato.</small>
    <label>Usuário${me ? '' : ' (opcional)'}
      <input name="username" autocomplete="off" autocapitalize="none" spellcheck="false"
        minlength="3" maxlength="30" aria-describedby="username-help"
        ${me ? `value="${escapeHtml(me.username)}" required` : 'placeholder="Gerado se ficar em branco"'}>
    </label>
    <small id="username-help">Identificador único de 3 a 30 caracteres em minúsculas. Comece com uma letra. Use a–z, 0–9, hífen ou sublinhado. Para evitar confusão, tratamos o e 0 como iguais, assim como i, l e 1.</small>
    ${me ? '' : '<small><strong>Código público</strong> · Geramos 11 letras e números ao criar sua conta. Copie o código no perfil.</small>'}
    <label class="discovery"><input type="checkbox" name="visible" ${me?.discoverable ? 'checked' : ''}>
      Permitir que outras contas encontrem meu perfil pelo usuário ou código
    </label>
    <label class="discovery"><input type="checkbox" name="feed_people" ${me?.feed_people ? 'checked' : ''} aria-describedby="feed-people-help">
      Aparecer na busca por nome, nas listas de seguidores e receber menções no Feed
    </label>
    <small id="feed-people-help">Marcar esta também liga a opção acima. Desmarcar a de cima desliga as duas.</small>
  </div>`;
}

export function agePage(needed: boolean, error = '') {
  const age = minAge();
  return page('Idade mínima', `<main id="main-content" tabindex="-1" class="access-panel settings">
    <header>${brand}<nav aria-label="Navegação"><a href="/">Continuar sem declarar</a></nav></header>
    <h1>Idade mínima para usar o TalkByte</h1>
    ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
    ${needed ? `<p>O TalkByte é para pessoas com pelo menos ${age} anos. Não pedimos data de nascimento nem documento: só esta declaração, que fica registrada na sua central de privacidade (art. 14 da LGPD). Se você tem menos de ${age} anos, não use o serviço e peça a exclusão da conta em <a href="/settings/privacy">Privacidade e segurança</a>.</p>
    <form method="post" action="/age">
      <label class="discovery"><input type="checkbox" name="age" required> ${escapeHtml(ageStatement(age))}</label>
      <button>Registrar declaração</button>
    </form>
    <p><a href="/">Agora não</a></p>` : `<p>Sua declaração de idade mínima já está registrada. Você pode consultá-la no histórico da <a href="/settings/privacy#history">central de privacidade</a>.</p><p><a href="/">Voltar</a></p>`}
  </main>`);
}

export type PasskeyUi = { available: boolean; reason?: string };

export function authPage(mode: 'login' | 'register', error = '', passkey?: PasskeyUi) {
  const register = mode === 'register';
  const title = register ? 'Crie seu workspace' : 'Entre no seu workspace';
  return page(title, `<main id="main-content" tabindex="-1" class="auth-layout">
    <section class="intro">
      ${brand}
      <div><h1>Seu trabalho.<br><em>Em um só lugar.</em></h1>
      <p>Organize conversas em canais e mantenha as decisões junto do trabalho.</p></div>
    </section>
    <section class="auth-panel">
      <form method="post" action="/${mode}">
        <h2>${title}</h2>
        ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
        ${register ? '<fieldset class="auth-group"><legend>Acesso</legend>' : ''}
        <label>E-mail<input name="email" type="email" autocomplete="email" required maxlength="254"></label>
        <label>Senha<input name="password" type="password" autocomplete="${register ? 'new-password' : 'current-password'}" required ${register ? 'minlength="12"' : ''} maxlength="128"></label>
        ${register ? `<small>Use pelo menos 12 caracteres.</small></fieldset>
        <fieldset class="auth-group"><legend>Seu perfil</legend>${identityFields()}</fieldset>
        <fieldset class="auth-group"><legend>Antes de criar</legend>
        <label class="discovery"><input type="checkbox" name="age" required> ${escapeHtml(ageStatement())}</label>
        <small>Só uma declaração: não pedimos data de nascimento nem documento.</small></fieldset>` : ''}
        <button>${register ? 'Criar workspace' : 'Entrar'}</button>
        ${register ? '' : '<a href="/recover">Perdi o acesso</a>'}
        <a href="/${register ? 'login' : 'register'}">${register ? 'Já tenho uma conta' : 'Criar conta'}</a>
      </form>
      ${!register && passkey ? passkeyBox('login', passkey) : ''}
    </section>
  </main>`, !register && passkey?.available ? '/passkey.js' : '');
}

/** Botão "Entrar com passkey" (login) ou "Usar passkey" (segundo passo). O passkey.js liga o botão; sem WebAuthn no navegador ele mostra o aviso. */
function passkeyBox(kind: 'login' | 'second', passkey: PasskeyUi) {
  if (!passkey.available) return `<div class="passkey-box"><p class="hint"><small>Passkeys indisponíveis aqui. ${escapeHtml(passkey.reason ?? '')}</small></p></div>`;
  return `<div class="passkey-box" data-passkey-box>
        <h3>${kind === 'login' ? 'Ou entre sem senha' : 'Ou use uma passkey'}</h3>
        <p><small>Passkey: o PIN, a biometria ou a chave de segurança do aparelho. ${kind === 'login' ? 'Dispensa a senha e o código.' : 'Dispensa o código do aplicativo.'}</small></p>
        <button type="button" class="secondary" data-passkey="${kind}" hidden>${kind === 'login' ? 'Entrar com passkey' : 'Usar passkey'}</button>
        <p role="status" data-passkey-status></p>
      </div>`;
}

/** Segunda etapa do login: código do autenticador (6 dígitos) ou código de recuperação. */
export function loginCodePage(recovery: boolean, error = '', passkey?: PasskeyUi) {
  return page('Código do autenticador', `<main id="main-content" tabindex="-1" class="auth-layout">
    <section class="intro">
      ${brand}
      <div><h1>Confirme<br><em>que é você.</em></h1>
      <p>Sua conta usa a verificação em duas etapas. A senha já foi aceita; falta o código.</p></div>
    </section>
    <section class="auth-panel">
      <form method="post" action="/login/code">
        <h2>${recovery ? 'Código de recuperação' : 'Código do autenticador'}</h2>
        ${error ? `<p class="error" id="code-error" role="alert">${escapeHtml(error)}</p>` : ''}
        <input type="hidden" name="mode" value="${recovery ? 'recovery' : 'totp'}">
        ${recovery
    ? `<label>Código de recuperação (letras e números)<input name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" required maxlength="24" pattern="[A-Za-z2-7 \\-]{10,24}"${error ? ' aria-describedby="code-error"' : ''}></label>
        <small>Cada código vale uma vez e é consumido ao entrar.</small>`
    : `<label>Código de 6 dígitos do aplicativo<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" required maxlength="7"${error ? ' aria-describedby="code-error"' : ''}></label>`}
        <label><input type="checkbox" name="remember" value="1">Lembrar este dispositivo por 30 dias</label>
        <small>Marque só em um aparelho seu. Você pode remover o dispositivo em Configurações, Segurança.</small>
        <button>Entrar</button>
        <a href="${recovery ? '/login/code' : '/login/code?recovery=1'}">${recovery ? 'Usar o código do aplicativo' : 'Usar código de recuperação'}</a>
        <a href="/login">Voltar ao login</a>
      </form>
      ${passkey ? passkeyBox('second', passkey) : ''}
    </section>
  </main>`, passkey?.available ? '/passkey.js' : '');
}

export const dateFormatter = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo'
});
const numberFormatter = new Intl.NumberFormat('pt-BR');

const paths = {
  feed: 'M4 5h16v14H4z M8 9h8m-8 4h4m-4 3h7',
  chat: 'M3 5h18v13H9l-5 3v-3H3z M7 10h10m-10 4h6',
  people: 'M3 20v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2 M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M19 8v6m-3-3h6',
  screen: 'M2 4h20v13H2z M12 17v4m-4 0h8',
  terminal: 'M3 4h18v16H3z M7 9l3 3-3 3m6 0h4',
  menu: 'M3 6h18M3 12h18M3 18h18',
  close: 'M5 5l14 14M19 5 5 19',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M4 21a8 7 0 0 1 16 0',
  send: 'M3 4l18 8-18 8 3-8z M6 12h14',
  jump: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14 M16 16l5 5',
  mute: 'M6 9a6 6 0 0 1 9.5-4.9 M18 9v4l2 3H8 M4 16l2-3V9 M10 20a2 2 0 0 0 4 0 M3 3l18 18',
  phone: 'M5 4h4l2 5-2.500 1.500a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A15 15 0 0 1 3 6a2 2 0 0 1 2-2',
  dm: 'M4 5h11v8H9l-3 3v-3H4z M9 17h6l3 3v-3h2V9h-3',
  news: 'M4 5h13v14H4z M17 9h3v8a2 2 0 0 1-2 2H4 M8 9h5 M8 13h5 M8 16h3',
  rss: 'M5 5a14 14 0 0 1 14 14 M5 11a8 8 0 0 1 8 8 M5.5 18.5h.01',
  group: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6 M3 20v-1a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v1 M16 5.2a3 3 0 0 1 0 5.6 M18 14a5 5 0 0 1 3 5v1',
  bolt: 'M13 3 5 13h6l-1 8 8-10h-6z',
  dash: 'M4 4h7v7H4z M13 4h7v4h-7z M13 11h7v9h-7z M4 14h7v6H4z',
  grid: 'M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z',
  devices: 'M3 6h12v9H3z M9 15v4 M7 19h4 M17 9h4v11h-4z',
  remote: 'M4 6l6 6-6 6 M12 18h8',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z M9 12l2 2 4-4',
  invite: 'M3 6h14v10H3z M3 7l7 5 7-5 M20 14v6 M17 17h6',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6 M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3 1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8 1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z'
};
export function icon(key: keyof typeof paths) {
  return `<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[key]}"/></svg>`;
}
// Com o id da conta, o servidor põe a foto da pessoa ao enviar a página (photos.ts, renderAvatars).
export function avatar(name: string, account?: string) {
  return `<span class="avatar" aria-hidden="true"${account ? ` data-avatar="${escapeHtml(account)}"` : ''}>${escapeHtml(Array.from(name)[0]?.toUpperCase() ?? '')}</span>`;
}
export const menu = `<button class="drawer-open" aria-controls="sidebar" aria-expanded="false">${icon('menu')}<span class="label"> Menu</span></button>`;
export const closeMenu = `<button class="drawer-close" aria-label="Fechar menu">${icon('close')}</button>`;
export const jump = '<a class="mobile-jump" href="#main-content">Ir para a conversa</a>';

// Essential destinations; the rest lives under "Mais ferramentas" in the sidebar.
// Without an access (communities stay isolated from workspaces) no workspace link is rendered.
export type TopDestination = 'dashboard' | 'direct' | 'posts' | 'communities' | 'skills';
export function topNav(access?: Access, current?: TopDestination) {
  const item = (href: string, key: keyof typeof paths, label: string, id: TopDestination) =>
    `<a href="${href}" title="${label}"${id === current ? ' aria-current="page"' : ''}>${icon(key)}<span class="label">${label}</span>${id === 'posts' ? unreadMarker : ''}</a>`;
  return `<nav class="top-nav" aria-label="Atalhos principais">
    <button type="button" class="goto-open secondary" data-goto title="Ir para… (Ctrl+K ou Cmd+K)" aria-label="Ir para…" aria-keyshortcuts="Control+K Meta+K">${icon('jump')}</button>
    ${item('/dashboard', 'dash', 'Dashboard', 'dashboard')}${access && permits(access.role, 'write') ? item(`/direct?workspace=${access.workspace_id}`, 'dm', 'Mensagens diretas', 'direct') : ''}
    ${item('/posts', 'news', 'Feed', 'posts')}${item('/communities', 'group', 'Comunidades', 'communities')}${item('/skills', 'bolt', 'Skills', 'skills')}
  </nav>`;
}

// Collapsible "Mais ferramentas"; the open state is remembered on this device only (panels.js and live.js).
export function toolsDetails(inner: string) {
  return `<details class="tools" data-remember="talkbyte-tools"><summary>Mais ferramentas</summary>${inner}</details>`;
}

export function workspaceTools(access: Access) {
  return toolsDetails(`<nav aria-label="Mais ferramentas">
        <a href="/saved">${icon('news')}Salvos</a>
        <a href="/workspaces">${icon('grid')}Workspaces</a>
        <a href="/feed">${icon('rss')}Fontes (RSS)</a>
        ${permits(access.role, 'manage') ? `<a href="/devices?workspace=${access.workspace_id}">${icon('devices')}Dispositivos</a>
        <a href="/remote?workspace=${access.workspace_id}">${icon('remote')}Remote Control</a>
        <a href="/agent?workspace=${access.workspace_id}">${icon('bolt')}Chats de IA</a>` : ''}
        ${permits(access.role, 'members') ? `<a href="/access?workspace=${access.workspace_id}">${icon('shield')}Gerenciar acesso</a>` : ''}
        ${permits(access.role, 'manage') ? `<a href="/workspace-privacy?workspace=${access.workspace_id}">${icon('shield')}Privacidade do workspace</a>` : ''}
      </nav>
      <details class="invite"><summary>${icon('invite')}Aceitar convite</summary>
        <form method="post" action="/invites/accept">
          <label>Código<input name="code" required maxlength="43" autocomplete="off"></label>
          <button>Participar</button>
        </form>
      </details>`);
}

// Campo de busca da barra lateral (workspace, thread, conversa direta e a própria página de resultados). Formulário nativo: funciona sem script.
// O atalho "/" (live.js) só foca este campo.
export function searchForm(access: Access, term = '', scope: SearchScope = 'all') {
  return `<form class="side-search" role="search" method="get" action="/search">
        <input type="hidden" name="workspace" value="${access.workspace_id}">
        ${scope === 'all' ? '' : `<input type="hidden" name="scope" value="${scope}">`}
        <input type="search" name="q" data-message-search aria-label="Buscar mensagens" placeholder="Buscar mensagens (/)" autocomplete="off"
          minlength="${minTermLength}" maxlength="${maxTermLength}" required value="${escapeHtml(term)}">
        <button class="secondary">Buscar</button>
      </form>`;
}

// Footer shared by every signed-in sidebar: profile, settings gear and sign out.
export function sidebarFooter(viewer: Pick<Viewer, 'name'> & { id?: string }) {
  return `<footer><a href="/profile" aria-label="Perfil e pessoas" title="Perfil e pessoas · ${escapeHtml(viewer.name)}">${avatar(viewer.name, viewer.id)}<span><span class="name">${escapeHtml(viewer.name)}</span><small>Perfil</small></span></a><a class="gear" href="/settings" aria-label="Configurações" title="Configurações">${icon('gear')}</a><form method="post" action="/logout"><button>Sair</button></form></footer>`;
}

// Only group channels the viewer can already read. Prefixes grant no permissions.
function channelGroups(channels: Channel[], active: Channel, channelQuery: string, muted: MutedRooms = {}) {
  const groups = new Map<string, Channel[]>();
  const loose: Channel[] = [];
  for (const channel of channels) {
    const prefix = channel.name.match(/^([^-]+)-./)?.[1];
    if (!prefix) loose.push(channel);
    else {
      const siblings = groups.get(prefix) ?? [];
      siblings.push(channel);
      groups.set(prefix, siblings);
    }
  }
  for (const group of groups.values()) if (group.length === 1) loose.push(group[0]);
  const links = (items: Channel[]) => items.map(channel => `<a data-switch data-channel="${escapeHtml(channel.name)}" data-room="${channel.id}" data-latest="${channel.latest ?? 0}" href="/?channel=${channel.id}${channelQuery}" ${channel.id === active.id ? 'aria-current="page"' : ''}${muted.rooms?.has(channel.id) ? ' class="muted"' : ''}><span>#</span> ${escapeHtml(channel.name)}${muteMark(muted.rooms?.get(channel.id))}${channel.id === active.id ? '' : countBadge(muted.mentions?.get(channel.id) ?? 0)}</a>`).join('');
  return links(loose) + Array.from(groups, ([prefix, group]) => group.length < 2 ? '' :
    `<details class="channel-group" open><summary>${escapeHtml(prefix)} <small>${group.length}</small></summary>${links(group)}</details>`
  ).join('');
}

// Aviso permanente (retenção definida pelo dono) para todos os membros, no topo do canal. Texto fixo; só números e datas variam.
export function retentionBanner(access: Pick<Access, 'retention'>) {
  const retention = access.retention;
  if (!retention) return '';
  const future = retention.from.getTime() > Date.now();
  return `<p class="retention-notice" role="note"><strong>Retenção de mensagens:</strong> este workspace apaga mensagens de canais e respostas de threads com mais de ${retention.days} dias, ${future ? 'a partir de' : 'desde'} <time datetime="${retention.from.toISOString()}">${escapeHtml(dateFormatter.format(retention.from))}</time>, por decisão do dono. O que for apagado não volta; copie antes o que precisar guardar. Mensagens diretas não são afetadas. <a href="/settings/privacy#powers">Poderes e limites</a></p>`;
}

// Campos de envio de um formulário de mensagem: chave de idempotência nova a cada página e, para o rascunho da aba (live.js),
// o destino (com a conta) e as chaves das próprias mensagens já gravadas, que confirmam o envio.
function sendFields(account: string, kind: 'channel' | 'thread' | 'direct', target: string, shown: Message[]) {
  const sent = shown.flatMap(message => message.sent ? [message.sent] : []).join(' ');
  return `<input type="hidden" name="key" value="${newSendKey()}" data-draft="${account}:${kind}:${escapeHtml(target)}" data-confirmed="${escapeHtml(sent)}">`;
}

type MutedRooms = { rooms?: Map<string, Mute>; mentions?: Map<string, number>; kept?: boolean };
const keptNotice = '<p class="kept" role="status">Mantida como não lida até você abrir de novo.</p>';

export function workspacePage(viewer: ListedViewer, access: Access, channels: Channel[], active: Channel, messages: Message[], error = '', scope = '', pins: Pin[] = [], aiSection = '', older?: string, archive = false, muted: MutedRooms = {}) {
  const actionQuery = `?workspace=${access.workspace_id}&amp;v=${scope}`;
  const channelQuery = `&amp;workspace=${access.workspace_id}`;
  const threadBase = `/threads?workspace=${access.workspace_id}&amp;channel=${active.id}`;
  return page(active.name, `<div class="workspace" data-scope="${scope}">
    <aside id="sidebar" aria-label="Navegação">
      <nav class="rail" tabindex="0" aria-label="Workspaces">
        ${viewer.access.map(item => `<form method="post" action="/workspaces/select">
          <button name="workspace" value="${item.workspace_id}" title="${escapeHtml(item.workspace_name)} · ${roleLabels[item.role]}"
            aria-label="Abrir ${escapeHtml(item.workspace_name)}" ${item.workspace_id === access.workspace_id ? 'aria-current="page"' : ''}>
            ${escapeHtml(Array.from(item.workspace_name.replace(/^Workspace de /, '') || item.workspace_name).slice(0, 2).join('').toUpperCase())}
          </button></form>`).join('')}
        <a href="/workspaces" aria-label="Criar ou alternar workspace" title="Criar ou alternar workspace">+</a>
      </nav>
      <div class="side-title">${brand}${closeMenu}</div>
      <div class="options" tabindex="0" role="region" aria-label="Opções do workspace">
      ${jump}
      <div class="workspace-label">${escapeHtml(access.workspace_name)} · ${roleLabels[access.role]}</div>
      ${searchForm(access)}
      <nav aria-label="Canais">
        <h2>Canais</h2>
        <input type="search" class="channel-search" aria-label="Filtrar canais" placeholder="Filtrar canais" autocomplete="off">
        <small data-filter-info role="status"></small>
        ${channelGroups(channels, active, channelQuery, muted)}
      </nav>
      ${aiSection}
      ${permits(access.role, 'channels') ? `<form class="channel-form" method="post" action="/channels${actionQuery}">
        <label>Novo canal<input name="name" required maxlength="40" placeholder="ex. produto"></label>
        <button aria-label="Criar canal">+</button>
      </form>` : ''}
      ${workspaceTools(access)}
      </div>
      ${sidebarFooter(viewer)}
    </aside>
    <main id="main-content" tabindex="-1" class="conversation">
      <header>${menu}<h1><span>#</span> ${escapeHtml(active.name)}</h1>${permits(access.role, 'write') ? callButton(access.workspace_id, 'channel', active.id) : ''}${topNav(access)}</header>
      ${permits(access.role, 'write') ? callBar(access.workspace_id, { kind: 'channel', target: active.id }) : ''}
      ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
      <div class="room-tools">${muted.kept ? keptNotice : ''}${muteMenu('channel', active.id, `/mute${actionQuery}`, muted.rooms?.get(active.id))}</div>
      ${retentionBanner(access)}
      ${archive ? `<p class="older-back"><a href="/?channel=${active.id}${channelQuery}">Voltar às mensagens recentes</a></p>` : `<div class="live-status" role="status"></div>
      <div class="presence-line" data-presence hidden><span class="presence-online"></span><span class="presence-typing" role="status" aria-live="polite"></span></div>`}
      ${pinPanel(pins, messages, permits(access.role, 'channels') ? `/messages/pin${actionQuery}` : '', id => `/?channel=${active.id}${channelQuery}&amp;before=${beforeFor(id)}#m-channel-${id}`)}
      <section tabindex="0" class="history" aria-label="${archive ? 'Mensagens mais antigas' : 'Últimas mensagens'}"${permits(access.role, 'write') ? ' data-react' : ''}${permits(access.role, 'channels') ? ` data-pin="/messages/pin${actionQuery}"` : ''} data-save="/messages/save${actionQuery}" data-unread="/messages/unread${actionQuery}"${archive ? '' : ` aria-live="polite"
        data-events="/events?channel=${active.id}${channelQuery}&amp;v=${scope}&amp;after=${messages.at(-1)?.id ?? '0'}&amp;since=${pageSince()}"
        data-thread-base="${threadBase}"`}>
        ${olderBox(older && `/?channel=${active.id}${channelQuery}&amp;before=${older}`, messages.length > 0)}
        ${messages.length ? withDays(messages, message => messageArticle(message, { threadLink: `${threadBase}&amp;message=${message.id}`, viewer: viewer.id, kind: 'channel', action: actionQuery, react: permits(access.role, 'write'), pin: permits(access.role, 'channels'), unread: true })) : archive ? '<p class="empty">Nenhuma mensagem nesta página.</p>' : '<div class="empty"><span aria-hidden="true">#</span><h2>Comece a conversa</h2><p>Envie a primeira mensagem neste canal.</p></div>'}
      </section>
      ${archive ? '' : permits(access.role, 'write') ? `<form class="composer" id="composer" method="post" action="/messages${actionQuery}">
        <input type="hidden" name="channel" value="${active.id}">${sendFields(viewer.id, 'channel', active.id, messages)}
        <label>Mensagem<textarea name="body" required maxlength="2000" rows="1" placeholder="Mensagem em #${escapeHtml(active.name)}"></textarea></label>
        <button>${icon('send')}Enviar</button>
      </form>` : '<p class="read-only">Seu papel permite ler mensagens.</p>'}
    </main>

  </div>`, '/call-status.js');
}

type ArticleOptions = { threadLink?: string; viewer?: string; kind: 'channel' | 'thread' | 'direct'; action: string; root?: boolean; edit?: boolean; react?: boolean; pin?: boolean; unread?: boolean };
// `root`: a mensagem raiz vista na página da thread; editar ou apagar volta para a própria thread.

// Só o autor vê "Opções" (editar e apagar); o servidor confere de novo. Funciona sem script: são formulários nativos.
function messageTools(message: Message, options: ArticleOptions) {
  if (!options.viewer || message.author_id !== options.viewer || message.deleted) return '';
  const hidden = `<input type="hidden" name="kind" value="${options.kind}"><input type="hidden" name="id" value="${message.id}">${options.root ? '<input type="hidden" name="from" value="thread">' : ''}`;
  return `<details class="msg-tools"><summary>Opções</summary><div class="msg-panel">
      ${options.edit === false ? '' : `<form method="post" action="/messages/edit${options.action}">${hidden}
        <label>Editar mensagem<textarea name="body" required maxlength="2000" rows="3">${escapeHtml(message.body)}</textarea></label>
        <button class="secondary">Salvar edição</button></form>`}
      <form method="post" action="/messages/delete${options.action}" data-confirm="Apagar esta mensagem para todos? Não dá para desfazer.">${hidden}<button class="secondary danger">Apagar mensagem</button></form>
    </div></details>`;
}

// "Mais": o que se usa menos (salvar e marcar como não lida). Formulários nativos; o public/live.js monta igual e envia sem recarregar.
function extraMenu(message: Message, options: ArticleOptions) {
  if (message.deleted || !options.viewer) return '';
  const hidden = `<input type="hidden" name="kind" value="${options.kind}"><input type="hidden" name="id" value="${message.id}">`;
  return `<details class="msg-extra"><summary>Mais</summary><div class="msg-panel">
      <form class="save-form" method="post" action="/messages/save${options.action}">${hidden}${options.root ? '<input type="hidden" name="from" value="thread">' : ''}<input type="hidden" name="save" value="${message.saved ? '0' : '1'}"><button class="secondary">${message.saved ? 'Remover dos salvos' : 'Salvar'}</button></form>
      ${options.unread ? `<form class="unread-form" method="post" action="/messages/unread${options.action}">${hidden}<button class="secondary">Marcar como não lida</button></form>` : ''}
    </div></details>`;
}

// Fixadas no topo do canal: texto por escape, "Ver na conversa" só quando a mensagem está na página. Quem administra o canal desafixa.
// A seção fica oculta quando vazia; o public/live.js a mantém ao vivo pelo evento `updated` (campo `pinned`).
function pinPanel(pins: Pin[], shown: Message[], action: string, jump: (id: string) => string) {
  const here = new Set(shown.map(message => message.id));
  return `<section class="pins" aria-label="Mensagens fixadas" data-pins${pins.length ? '' : ' hidden'}>
    <h2>Fixadas</h2>
    <ul>${pins.map(pin => `<li data-pin-id="${pin.id}"><strong>${escapeHtml(pin.author)}</strong>
      <p>${escapeHtml(pin.body)}</p>
      <span class="pin-actions"><a href="${here.has(pin.id) ? `#m-channel-${pin.id}` : jump(pin.id)}">Ver na conversa</a>
      ${action ? `<form method="post" action="${action}"><input type="hidden" name="id" value="${pin.id}"><input type="hidden" name="pin" value="0"><button class="secondary">Desafixar</button></form>` : ''}</span></li>`).join('')}</ul>
  </section>`;
}

// Só dono e administrador fixam (o servidor confere de novo). Formulário nativo, funciona sem script.
function pinTool(message: Message, options: ArticleOptions) {
  if (!options.pin || message.deleted || options.kind !== 'channel' || options.root) return '';
  return `<form class="pin-form" method="post" action="/messages/pin${options.action}"><input type="hidden" name="id" value="${message.id}"><input type="hidden" name="pin" value="${message.pinned ? '0' : '1'}"><button class="secondary" aria-pressed="${message.pinned ? 'true' : 'false'}">${message.pinned ? 'Desafixar' : 'Fixar'}</button></form>`;
}

// Reações: botões nativos em formulários (funcionam sem script; public/live.js troca por fetch). Só quem escreve reage;
// quem só lê vê as contagens. Texto e símbolos vêm da lista fechada do servidor, nunca da mensagem.
const reactionHidden = (message: Message, options: ArticleOptions, code: string) =>
  `<input type="hidden" name="kind" value="${options.kind}"><input type="hidden" name="id" value="${message.id}">${options.root ? '<input type="hidden" name="from" value="thread">' : ''}<input type="hidden" name="code" value="${code}">`;

function reactionBar(message: Message, options: ArticleOptions) {
  const list = message.reactions ?? [];
  if (message.deleted || !list.length) return '';
  const chips = list.map(item => {
    const meta = reactionCodes.find(entry => entry.code === item.code)!;
    const label = `${meta.label}, ${item.count} ${item.count === 1 ? 'pessoa' : 'pessoas'}`;
    const face = `<span aria-hidden="true">${meta.glyph}</span><span class="count">${item.count}</span>`;
    return options.react
      ? `<form class="react-form" method="post" action="/messages/react${options.action}" data-code="${item.code}">${reactionHidden(message, options, item.code)}<button class="reaction" aria-pressed="${item.mine}" aria-label="${label}" title="${meta.label}">${face}</button></form>`
      : `<span class="reaction" role="img" aria-label="${label}">${face}</span>`;
  }).join('');
  return `<div class="reactions" role="group" aria-label="Reações">${chips}</div>`;
}

function reactionMenu(message: Message, options: ArticleOptions) {
  if (message.deleted || !options.react) return '';
  return `<details class="react-add"><summary aria-label="Adicionar reação" title="Reagir">+</summary><div class="react-menu">${reactionCodes.map(meta =>
    `<form class="react-form" method="post" action="/messages/react${options.action}" data-code="${meta.code}">${reactionHidden(message, options, meta.code)}<button class="reaction" aria-label="${meta.label}" title="${meta.label}"><span aria-hidden="true">${meta.glyph}</span></button></form>`).join('')}</div></details>`;
}

// Ações da mensagem. No computador é uma barra que aparece com o mouse ou o foco (CSS); no toque, um botão abre o mesmo
// bloco pelo `popover` nativo. Funciona sem script. O public/live.js monta a mesma estrutura ao vivo.
function messageActions(message: Message, options: ArticleOptions) {
  const actions = [
    reactionMenu(message, options),
    options.threadLink ? `<a class="open-thread" href="${options.threadLink}">Abrir thread</a>` : '',
    pinTool(message, options),
    messageTools(message, options),
    extraMenu(message, options)
  ].filter(Boolean).join('\n        ');
  return actionSheet(`actions-${options.kind}-${message.id}${options.root ? '-root' : ''}`, message.author, actions);
}

// Botão "⋯" e a barra (ou folha) de ações, comuns aos canais e às comunidades. `actions` já é HTML escapado.
// aria-live="off": numa lista ao vivo, o leitor de tela anuncia a mensagem, não os botões dela.
export function actionSheet(id: string, name: string, actions: string) {
  if (!actions) return '';
  const author = escapeHtml(name);
  return `<div class="msg-bar" aria-live="off">
      <button type="button" class="msg-more" popovertarget="${id}" aria-label="Opções de ${author}"><span aria-hidden="true">⋯</span></button>
      <div class="msg-actions" id="${id}" popover role="group" aria-label="Ações de ${author}">
        ${actions}
        <button type="button" class="msg-close secondary" popovertarget="${id}" popovertargetaction="hide">Fechar</button>
      </div></div>`;
}

// Topo do histórico: link comum para a página anterior (funciona sem script), que o public/live.js carrega no lugar.
// Sem página anterior, o aviso de início. `href` já vem escapado.
export function olderBox(href: string | undefined, hasMessages: boolean) {
  if (href) return `<p class="older" data-older-box><a class="older-link" data-older href="${href}">Mensagens mais antigas</a></p>`;
  return hasMessages ? '<p class="older history-start" data-older-box>Início da conversa</p>' : '';
}

function messageArticle(message: Message, options: ArticleOptions) {
  return `<article id="m-${options.kind}-${message.id}" data-id="${message.id}"${message.pinned ? ' data-pinned' : ''} data-group="${authorGroup(message.author_id)}"${options.root ? ' data-root' : ''}${message.deleted ? ' data-deleted' : ''}>
    ${avatar(message.author, message.author_id)}
    <div class="message"><strong>${escapeHtml(message.author)}</strong>
      <time datetime="${message.created_at.toISOString()}">${dateFormatter.format(message.created_at)}</time>
      <p${message.deleted ? ' class="deleted"' : ''}>${message.deleted ? 'Mensagem apagada.' : messageHtml(message.body)}</p>${message.edited && !message.deleted ? '<small class="edited">(editado)</small>' : ''}
      ${reactionBar(message, options)}
      ${messageActions(message, options)}
    </div>
  </article>`;
}

export function threadPage(viewer: Viewer, access: Access, thread: ChannelThread, archive: boolean, revision: string) {
  const scope = `?workspace=${access.workspace_id}&amp;channel=${thread.channel.id}&amp;message=${thread.parent.id}`;
  const live = archive ? '' : `aria-live="polite" data-events="/threads/events${scope}&amp;v=${revision}&amp;after=${thread.replies.at(-1)?.id ?? '0'}&amp;since=${pageSince()}"`;
  return page(`Thread em #${thread.channel.name}`, `<div class="workspace">
    <aside id="sidebar" aria-label="Navegação">
      <div class="side-title">${brand}${closeMenu}</div>
      <div class="options" tabindex="0" role="region" aria-label="Opções da thread">
      ${jump}
      <div class="workspace-label">${escapeHtml(access.workspace_name)} · ${roleLabels[access.role]}</div>
      <nav aria-label="Atalhos"><a href="/?workspace=${access.workspace_id}&amp;channel=${thread.channel.id}">${icon('chat')}Voltar ao canal</a></nav>
      ${searchForm(access)}
      ${workspaceTools(access)}
      </div>
      ${sidebarFooter(viewer)}
    </aside>
    <main id="main-content" tabindex="-1" class="conversation">
      <header>${menu}<h1>Thread em #${escapeHtml(thread.channel.name)}</h1>${topNav(access)}</header>
      ${permits(access.role, 'write') ? callBar(access.workspace_id) : ''}
      ${archive ? `<p><a href="/threads${scope}">Voltar às respostas recentes</a></p>` : '<div class="live-status" role="status"></div><div class="presence-line" data-presence hidden><span class="presence-online"></span><span class="presence-typing" role="status" aria-live="polite"></span></div>'}
      <section tabindex="0" class="history" aria-label="Mensagem original e respostas" ${live}${permits(access.role, 'write') ? ' data-react' : ''} data-save="/messages/save?workspace=${access.workspace_id}&amp;v=${revision}">
        <h2>Mensagem original</h2>
        ${daySeparator(dayKey(thread.parent.created_at), new Date(), true)}
        ${messageArticle(thread.parent, { viewer: viewer.id, kind: 'channel', action: `?workspace=${access.workspace_id}&amp;v=${revision}`, root: true, react: permits(access.role, 'write') })}
        <h2>Respostas <span data-reply-count="${thread.total}">(${numberFormatter.format(BigInt(thread.total))})</span></h2>
        ${olderBox(thread.older && `/threads${scope}&amp;before=${thread.older}`, thread.replies.length > 0)}
        ${thread.replies.length ? withDays(thread.replies, message => messageArticle(message, { viewer: viewer.id, kind: 'thread', action: `?workspace=${access.workspace_id}&amp;v=${revision}`, react: permits(access.role, 'write') })) :
          '<p class="empty">Nenhuma resposta nesta página.</p>'}
      </section>
      ${archive ? '' : `${permits(access.role, 'write') ? `<form class="composer" id="composer" method="post" action="/threads/reply${scope}&amp;v=${revision}">${sendFields(viewer.id, 'thread', thread.parent.id, thread.replies)}
        <label>Resposta<textarea name="body" required maxlength="2000" rows="1" placeholder="Escreva uma mensagem"></textarea></label>
        <button>Responder</button>
      </form>` : '<p class="read-only">Seu papel permite ler respostas.</p>'}
      `}
    </main>
  </div>`, '/call-status.js');
}

type DirectThread = { id: string; peer: string; removed?: boolean; messages: Message[]; older?: string; archive: boolean };

export function directPage(
  viewer: Viewer, access: Access, contacts: DirectContact[], conversations: DirectContact[], filter: string, scope: string, thread?: DirectThread,
  statuses: { peer?: string; contacts?: Map<string, string> } = {}, muted: Map<string, Mute> = new Map(), kept = false
) {
  const query = `?workspace=${access.workspace_id}`;
  const inbox = `/direct${query}`;
  const selected = thread ? `${inbox}&amp;conversation=${thread.id}` : inbox;
  return page('Mensagens diretas', `<div class="workspace" data-scope="${scope}">
    <aside id="sidebar" aria-label="Navegação">
      <div class="side-title">${brand}${closeMenu}</div>
      <div class="options" tabindex="0" role="region" aria-label="Opções de conversa">
      ${jump}
      <div class="workspace-label">${escapeHtml(access.workspace_name)} · ${roleLabels[access.role]}</div>
      <a data-switch href="/${query}">← Voltar ao workspace</a>
      ${searchForm(access)}
      <nav aria-label="Conversas diretas">
        <h2>Conversas</h2>
        ${conversations.map(item => `<a data-switch data-room="${item.id}" data-latest="${item.latest ?? 0}" href="${inbox}&amp;conversation=${item.id}" ${thread?.id === item.id ? 'aria-current="page"' : ''}${muted.has(item.id) ? ' class="muted"' : ''}>${avatar(item.name, item.peer_id)}${escapeHtml(item.name)}${muteMark(muted.get(item.id))}</a>`).join('')}
      </nav>
      <form action="/direct" method="get">
        <input name="workspace" type="hidden" value="${access.workspace_id}">
        <label>Buscar membro<input name="q" maxlength="80" value="${escapeHtml(filter)}"></label>
        <button class="secondary">Buscar</button>
      </form>
      ${contacts.length ? `<form action="/direct/start${query}&amp;v=${scope}" method="post">
        <label>Membro<select name="peer" required>${contacts.map(contact =>
          `<option value="${contact.id}">${escapeHtml(contact.name)}</option>`).join('')}</select></label>
        <button class="secondary">Abrir conversa</button>
      </form>` : '<p class="side-empty">Nenhum membro disponível.</p>'}
      ${contacts.length ? `<details class="people-list"${statuses.contacts?.size ? ' open' : ''}><summary>Pessoas do workspace</summary><ul>${contacts.map(contact =>
        `<li><form action="/direct/start${query}&amp;v=${scope}" method="post"><input type="hidden" name="peer" value="${contact.id}">
          <button class="secondary">${escapeHtml(contact.name)}</button></form>${statuses.contacts?.get(contact.id) ?? ''}</li>`).join('')}</ul></details>` : ''}
      ${workspaceTools(access)}
      </div>
      ${sidebarFooter(viewer)}
    </aside>
    <main id="main-content" tabindex="-1" class="conversation">
      <header>${menu}<h1>${thread ? escapeHtml(thread.peer) : 'Mensagens diretas'}</h1>${thread && !thread.removed ? callButton(access.workspace_id, 'direct', thread.id) : ''}${topNav(access, 'direct')}</header>
      ${callBar(access.workspace_id, thread && !thread.removed ? { kind: 'direct', target: thread.id } : undefined)}
      ${statuses.peer ? `<p class="peer-status">${statuses.peer}</p>` : ''}
      ${thread ? `<div class="room-tools">${kept ? keptNotice : ''}${muteMenu('direct', thread.id, `/mute${query}&amp;v=${scope}`, muted.get(thread.id))}</div>` : ''}
      ${thread ? `
        ${thread.archive ? `<p><a href="${selected}">Voltar às mensagens recentes</a></p>` : '<div class="live-status" role="status"></div><div class="presence-line" data-presence hidden><span class="presence-online"></span><span class="presence-typing" role="status" aria-live="polite"></span></div>'}
        <section tabindex="0" class="history" aria-label="Histórico de mensagens"${thread.removed ? '' : ' data-react'} data-save="/messages/save${query}&amp;v=${scope}" data-unread="/messages/unread${query}&amp;v=${scope}" ${thread.archive || thread.removed ? '' :
          `aria-live="polite" data-events="/direct/events${query}&amp;v=${scope}&amp;conversation=${thread.id}&amp;after=${thread.messages.at(-1)?.id ?? '0'}&amp;since=${pageSince()}"`}>
          ${olderBox(thread.older && `${selected}&amp;before=${thread.older}`, thread.messages.length > 0)}
          ${thread.messages.length ? withDays(thread.messages, message => messageArticle(message, { viewer: viewer.id, kind: 'direct', action: `${query}&amp;v=${scope}`, edit: !thread.removed, react: !thread.removed, unread: true })) :
            '<p class="empty">Nenhuma mensagem nesta página.</p>'}
        </section>
        ${thread.removed ? '<p class="empty" role="status">Esta conta foi removida: não é possível responder nesta conversa. O histórico continua aqui para você.</p>' : ''}
        ${thread.archive || thread.removed ? '' : `<form class="composer" id="composer" method="post" action="/direct/send${query}&amp;v=${scope}">
          <input name="conversation" type="hidden" value="${thread.id}">${sendFields(viewer.id, 'direct', thread.id, thread.messages)}
          <label>Mensagem<textarea name="body" required maxlength="2000" rows="1" placeholder="Escreva uma mensagem"></textarea></label>
          <button>${icon('send')}Enviar</button>
        </form>`}
      ` : '<section tabindex="0" class="history" aria-label="Conversas diretas"><p>Escolha uma conversa ou abra uma com outro membro do workspace.</p></section>'}
    </main>
  </div>`, '/call-status.js');
}

export const roleLabels: Record<Role, string> = {
  owner: 'Proprietário', administrator: 'Administrador', member: 'Membro', guest: 'Convidado'
};
const stateLabels: Record<Invite['state'], string> = {
  active: 'Ativo', expired: 'Expirado', revoked: 'Revogado', used: 'Usado'
};

export function workspacesPage(viewer: ListedViewer) {
  const active = viewer.active;
  return page('Workspaces', `<main id="main-content" class="access-panel spaces" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="/settings">Configurações</a></nav></header>
    <h1>Workspaces</h1>
    <p>${active ? 'Troque de espaço nesta sessão. Os outros dispositivos continuam onde estão.'
      : 'O acesso anterior terminou. Selecione um workspace para continuar.'}</p>
    <ul>${viewer.access.map(item => {
      const current = item.workspace_id === active?.workspace_id;
      return `<li><div><strong>${escapeHtml(item.workspace_name)}</strong>
        <small>${roleLabels[item.role]}${current ? ' · Atual' : ''}</small></div>
        ${current ? `<a href="/?workspace=${item.workspace_id}">Continuar</a>`
          : `<form method="post" action="/workspaces/select">
            <button name="workspace" value="${item.workspace_id}">Abrir</button></form>`}
      </li>`;
    }).join('')}</ul>
    ${active && permits(active.role, 'members') ? `<a href="/access?workspace=${active.workspace_id}">Gerenciar acesso</a>` : ''}
    ${active && permits(active.role, 'manage') ? `<a href="/workspace-privacy?workspace=${active.workspace_id}">Privacidade do workspace</a>` : ''}
    ${active && active.role !== 'owner' ? `<form action="/workspaces/leave?workspace=${active.workspace_id}&amp;v=${hashToken(viewer.scope + ':' + active.access_version)}"
      method="post" data-confirm="Sair deste workspace? Você precisará de outro convite para voltar.">
      <button class="secondary">Sair deste workspace</button></form>` : ''}
    <h2>Novo workspace</h2>
    <form method="post" action="/workspaces/create">
      <label>Nome do workspace<input name="name" maxlength="80" required></label>
      <button>Criar workspace</button>
    </form>
  </main>`);
}

/** O que a reautenticação pede nesta conta: a senha sempre; código com 2FA ativa; o botão de passkey quando há uma e este endereço aceita. */
export type ReauthView = { twoFactor: boolean; passkey: boolean };
export type AccessFlash = { form: string; message: string; role: string; days?: string };

function reauthFields(view: ReauthView, purpose: 'bridge_pair' | 'admin_grant', options: { required?: boolean; error?: string } = {}) {
  const required = options.required ? ' required' : '';
  return `<label>Sua senha atual<input type="password" name="password" autocomplete="current-password" maxlength="128"${required}${options.error ? ' autofocus' : ''}></label>
        ${view.twoFactor ? `<label>Código do aplicativo ou de recuperação<input name="code" autocomplete="one-time-code" maxlength="24" spellcheck="false"${required}></label>` : ''}
        ${view.twoFactor && view.passkey ? `<button type="button" class="secondary" data-passkey="stepup" data-purpose="${purpose}" hidden>Usar passkey em vez do código</button>
        <p role="status" data-passkey-status></p>` : ''}
        ${options.error ? `<p class="error" role="alert">${escapeHtml(options.error)}</p>` : ''}`;
}

export function accessPage(access: Access, revision: string, data: { invites: Invite[]; members: Member[] }, code?: string,
  reauth: ReauthView = { twoFactor: false, passkey: false }, flash?: AccessFlash, phone = false) {
  const query = `?workspace=${access.workspace_id}`;
  const action = query + '&amp;v=' + revision;
  // Celular ligado não concede o papel de administrador: a opção some e a página explica onde fazer.
  const options = ['member','guest',...(access.role === 'owner' && !phone ? ['administrator'] : [])] as Role[];
  const choices = (except?: Role, chosen?: string) => options.filter(role => role !== except)
    .map(role => `<option value="${role}"${role === chosen ? ' selected' : ''}>${roleLabels[role]}</option>`).join('');
  // Só o dono vê a opção Administrador; o bloco abaixo aparece quando ela é escolhida (style.css) e é conferido no servidor.
  const grant = (form: string) => options.includes('administrator')
    ? `<div class="reauth"><p>Administrador pode gerenciar pessoas: confirme que é você.</p>${reauthFields(reauth, 'admin_grant', { error: flash?.form === form ? flash.message : undefined })}</div>` : '';
  const listed = flash && (flash.form === 'invite' || data.members.some(member => member.id === flash.form));
  const endless = data.members.filter(member => member.role === 'guest' && !member.expires_at);
  return page('Gerenciar acesso', `<main id="main-content" tabindex="-1" class="access-panel">
    ${brand}
    <nav aria-label="Navegação"><p><a href="/${query}">Voltar ao workspace</a></p></nav>
    <h1>Gerenciar acesso</h1>
    <p>${escapeHtml(access.workspace_name)}</p>
    ${phone && access.role === 'owner' ? '<p class="hint">Este aparelho está ligado como celular. Convidar ou promover administrador não é feito aqui. Faça isso no computador.</p>' : ''}
    ${flash && !listed ? `<p class="error" role="alert">${escapeHtml(flash.message)}</p>` : ''}
    <form class="grant-form" action="/access/invites${action}" method="post">
      <label>Papel<select name="role">
        ${choices(undefined, flash?.form === 'invite' ? flash.role : undefined)}
      </select></label>
      <label>Validade do convidado em dias (opcional, de 1 a 365; só vale para o papel Convidado)<input name="days" type="number" min="1" max="365" inputmode="numeric" autocomplete="off" value="${escapeHtml(flash?.form === 'invite' ? flash.days ?? '' : '')}"></label>
      ${grant('invite')}
      <button>Criar convite</button>
    </form>
    ${code ? `<p>Compartilhe este código de uso único. Ele expira em 24 horas.</p>
      <label>Código do convite<input name="invite-code" readonly value="${code}"></label>` : ''}
    <h2>Convites</h2>
    <ul>${data.invites.map(invite => `<li>${roleLabels[invite.role]}${invite.guest_days ? ` (validade de ${invite.guest_days} dias)` : invite.role === 'guest' ? ' (sem validade)' : ''} · ${stateLabels[invite.state]} · ${dateFormatter.format(invite.expires_at)}
      ${invite.state === 'active' ? revoke('invite', invite.id, action) : ''}</li>`).join('')}</ul>
    <h2>Membros</h2>
    ${endless.length ? `<p class="warning">Convidados sem validade (o acesso não vence sozinho): ${endless.map(member => '@' + escapeHtml(member.username)).join(', ')}. Defina um prazo abaixo ou revogue o acesso.</p>` : ''}
    <ul>${data.members.map(member => `<li><div><strong>${escapeHtml(member.name)}</strong> · @${escapeHtml(member.username)} · ${roleLabels[member.role]}</div>
      <form class="grant-form" action="/access/role${action}" method="post" data-confirm="Alterar o papel e encerrar os acessos anteriores?">
        <input type="hidden" name="id" value="${member.id}">
        <label>Novo papel<select name="role">${choices(member.role, flash?.form === member.id ? flash.role : undefined)}</select></label>
        ${member.role === 'guest' ? '' : `<label>Validade em dias, de 1 a 365 (obrigatória ao mudar para Convidado; deixe em branco nos outros papéis)<input name="days" type="number" min="1" max="365" inputmode="numeric" autocomplete="off"></label>`}
        ${member.role === 'administrator' ? '' : grant(member.id)}
        <button>Alterar papel</button>
      </form>
      ${member.role === 'guest' ? `${!member.expires_at ? '<p class="warning">Convidado sem validade: o acesso não vence.</p>'
        : member.expired ? `<p class="warning">Acesso vencido em ${dateFormatter.format(member.expires_at)}. Salve um novo prazo para devolver o acesso; sem isso a associação é removida em instantes.</p>`
          : `<p>Acesso até ${dateFormatter.format(member.expires_at)}</p>`}
      <form action="/access/guest-expiry${action}" method="post" data-confirm="Alterar a validade deste convidado?">
        <input type="hidden" name="id" value="${member.id}">
        <label>Validade a partir de agora, em dias (em branco: sem validade)<input name="days" type="number" min="1" max="365" inputmode="numeric" autocomplete="off"></label>
        <button>Salvar validade</button>
      </form>` : ''}
      ${revoke('member', member.id, action)}</li>`).join('')}</ul>
  </main>`, reauth.twoFactor && reauth.passkey ? '/passkey.js' : '');
}

function revoke(kind: 'invite' | 'member', id: string, query: string) {
  return `<form action="/access/revoke-${kind}${query}" method="post" data-confirm="${kind === 'invite' ? 'Revogar este convite?' : 'Remover esta pessoa do workspace?'}">
    <input type="hidden" name="id" value="${id}">
    <button>${kind === 'invite' ? 'Revogar convite' : 'Revogar acesso'}</button>
  </form>`;
}

// Situação da credencial do Bridge (bridge.ts): só texto fixo e datas.
function credentialNotice(device: Device) {
  if (device.revoke_reason === 'token_reuse') return '<small class="error">Desconectado por segurança: uma credencial antiga foi reutilizada. Pareie de novo.</small>';
  if (device.revoked_at) return '';
  if (device.expired) return '<small class="error">Sem contato há mais de 90 dias: a credencial deixou de valer. Revogue e pareie de novo.</small>';
  const notices = [];
  if (device.expiresSoon) notices.push(`<small class="error">A credencial deixa de valer em ${dateFormatter.format(device.expiresSoon)} se o Bridge não se conectar antes.</small>`);
  if (device.outdated) notices.push('<small>Este Bridge ainda não troca a credencial sozinho. Atualize o Bridge neste computador.</small>');
  return notices.join('');
}

export function devicesPage(access: Access, devices: Device[], requests: BridgeRequest[], pair?: { code: string; expires: number }, desktop = false,
  reauth: ReauthView = { twoFactor: false, passkey: false }, error?: string, openCodes = false) {
  const revocable = Boolean(pair) || openCodes || devices.some(device => !device.revoked_at);
  const query = `?workspace=${access.workspace_id}`;
  return page('Dispositivos', `<main id="main-content" tabindex="-1" class="access-panel devices">
    <header>${brand}<nav aria-label="Navegação"><a href="/${query}">← Workspace</a></nav></header>
    <h1>Dispositivos</h1>
    ${desktop ? desktopBridgePanel(query, pair, reauth, error) : `<section class="pair-panel">
      <h2>${icon('screen')} Conectar o TalkByte Bridge</h2>
      <p>Parear dá a um computador acesso a este workspace: confirme que é você.</p>
      <form action="/devices/pair${query}" method="post">
        ${reauthFields(reauth, 'bridge_pair', { required: true, error })}
        <button>Gerar código de pareamento</button></form>
      ${pair ? `<div data-pair="/devices/pair-state${query}" data-expires="${pair.expires}">
        <input name="pairing-code" readonly value="${pair.code}" type="hidden">
        <p class="pair-code" aria-label="Código de pareamento">${pair.code.match(/.{1,6}/g)?.join(' ')}</p>
        <button type="button" data-copy>Copiar código</button> <span role="status" data-copied></span>
        <p data-state role="status">Aguardando o Bridge…</p><time></time>
        <a href="/devices${query}">Atualizar lista</a>
      </div>` : ''}
      <ol class="pair-steps">
        <li>Abra o terminal no computador com o Bridge instalado. Confirme o endereço do seu servidor privado.</li>
        <li>Execute <code>talkbyte-bridge pair <span data-bridge-origin>ORIGEM</span> "Meu computador"</code>Use HTTPS entre computadores. Um endereço local só funciona na mesma máquina.</li>
        <li>Gere o código no servidor web. Copie e cole apenas quando o terminal pedir. Não envie pelo chat nem salve no histórico do terminal.</li>
        <li>Após a confirmação, execute <code>talkbyte-bridge connect</code> e confira o último contato. Para desconectar definitivamente, selecione Revogar dispositivo e confirme.</li>
      </ol>
    </section>`}
    <h2>Seus dispositivos</h2>
    <p>O vínculo permite pedir diagnósticos e tarefas com aprovação local. Último contato não garante conexão.
    O Bridge troca a própria credencial sozinho; sem contato por 90 dias, ela deixa de valer.
    Revogar bloqueia o acesso ao servidor, sem confirmar a parada do modelo local.</p>
    <form class="revoke-all" action="/devices/revoke${query}" method="post" data-confirm="Revogar todos os dispositivos e códigos de pareamento deste workspace?">
      <button class="secondary danger" name="all" value="workspace"${revocable ? '' : ' disabled aria-describedby="revoke-all-help"'}>Revogar todos os dispositivos e códigos deste workspace</button>
      ${revocable ? '' : '<small id="revoke-all-help">Não há o que revogar: nenhum dispositivo vinculado nem código de pareamento em aberto.</small>'}
    </form>
    ${devices.length ? '' : '<p>Nenhum dispositivo vinculado.</p>'}
    <ul>${devices.map(device => `<li>${icon('screen')}<div class="device-name"><strong>${escapeHtml(device.name)}</strong>
      <small>${device.revoked_at ? 'Revogado' : device.expired ? 'Expirado' : 'Vinculado'} · Último contato ${dateFormatter.format(device.last_seen_at)}</small>
      ${credentialNotice(device)}
      ${device.revoked_at ? '' : `<small>${device.remote === 'running' ? 'Diagnóstico remoto ativo' : device.remote ? 'Diagnóstico aguardando aprovação' : 'Sem diagnóstico ativo'}
      ${device.jobs.map(job => ` · ${escapeHtml(job.adapter)} · ${job.state === 'running' ? 'Tarefa em execução' : job.state === 'pending' ? 'Aguardando aprovação' : 'Cancelamento solicitado'}`).join('')}
      ${device.deadline ? ` · Próximo vencimento ${dateFormatter.format(device.deadline)}` : ''}</small>`}</div>
      ${device.revoked_at ? '' : `${device.expired ? '' : `<form action="/devices/status${query}" method="post">
        <input type="hidden" name="id" value="${device.id}"><button>Solicitar confirmação</button>
      </form>`}<form action="/devices/revoke${query}" method="post" data-confirm="Revogar o acesso deste dispositivo e interromper as sessões?">
        <input type="hidden" name="id" value="${device.id}"><button class="secondary danger">Revogar dispositivo</button>
      </form>`}</li>`).join('')}</ul>
    <h2>Solicitações de confirmação</h2>
    ${requests.length ? '' : '<p>Nenhuma solicitação registrada.</p>'}
    <ul>${requests.map(request => `<li>${escapeHtml(request.name)} · ${requestLabels[request.state]}
      ${request.state === 'pending' ? `<form action="/devices/cancel-request${query}" method="post">
        <input type="hidden" name="id" value="${request.id}"><button>Cancelar solicitação</button>
      </form>` : ''}</li>`).join('')}</ul>
  </main>`, reauth.twoFactor && reauth.passkey ? '/passkey.js' : '');
}

// App de computador: o Bridge vai junto. A página só pede; a confirmação é numa janela do aplicativo (desktop-link.js).
function desktopBridgePanel(query: string, pair: { code: string } | undefined, reauth: ReauthView, error?: string) {
  return `<section class="pair-panel" data-desktop-bridge${pair ? ` data-code="${escapeHtml(pair.code)}"` : ''}>
      <h2>${icon('screen')} A IA deste computador</h2>
      <p>A IA roda só aqui, no seu computador, pelo Ollama. Cada mensagem abre uma janela para você aprovar antes de chegar ao modelo.</p>
      <p data-desktop-status role="status">Conferindo este computador…</p>
      <p data-desktop-error role="alert"></p>
      <form action="/devices/pair${query}" method="post" data-desktop-link hidden>
        ${reauthFields(reauth, 'bridge_pair', { required: true, error })}
        <button>Ligar este computador</button></form>
      <label data-desktop-models hidden>Modelo local <select></select></label>
      <button type="button" data-desktop-toggle hidden></button>
      <button type="button" class="secondary" data-desktop-unlink hidden>Desligar este computador</button>
      <p><small>Só o Ollama é aceito por enquanto. O TalkByte não instala programas nem baixa modelos.</small></p>
    </section>
    <script src="/desktop-link.js" defer></script>`;
}

const requestLabels: Record<BridgeRequest['state'], string> = {
  pending: 'Aguardando aprovação local', approved: 'Confirmado localmente',
  denied: 'Recusado localmente', cancelled: 'Cancelado',
  expired: 'Expirado', revoked: 'Dispositivo revogado'
};

const remoteLabels: Record<RemoteState, string> = {
  pending: 'Aguardando aprovação', running: 'Em andamento', completed: 'Diagnóstico concluído',
  denied: 'Recusado', cancelled: 'Cancelado', expired: 'Expirado', revoked: 'Dispositivo revogado'
};

export function remotePage(access: Access, devices: Device[], sessions: RemoteSession[], selected: string | null, revision: string) {
  const scope = `?workspace=${access.workspace_id}`;
  const active = sessions.find(session => session.id === selected);
  const linked = devices.filter(device => !device.revoked_at);
  return page('Remote Control', `<main id="main-content" tabindex="-1" class="access-panel">
    ${brand}
    <nav aria-label="Navegação"><p><a href="/${scope}">Voltar ao workspace</a></p></nav>
    <h1>Remote Control</h1>
    <p><a href="/agent${scope}">Conversas de IA e limites</a></p>
    <p>Solicite um diagnóstico de um dispositivo pareado. A operação depende da aprovação no Bridge.</p>
    <h2>Dispositivos</h2>
    ${linked.length ? '' : `<div class="pair-panel">
      <p><strong>Nenhum computador ligado ainda.</strong> Para ligar o primeiro:</p>
      <ol class="pair-steps">
        <li>No computador, instale o TalkByte Bridge seguindo o guia de instalação que acompanha o pacote (BRIDGE_INSTALLATION). Ele precisa do Node.js 24.</li>
        <li>Aqui no navegador, abra <a href="/devices${scope}">Dispositivos</a> e selecione Gerar código de pareamento.</li>
        <li>Cole o código quando o terminal pedir. Use HTTPS entre computadores. Comando: <code>talkbyte-bridge pair <span data-bridge-origin>ORIGEM</span> "Meu computador"</code></li>
        <li>Deixe o Bridge ligado neste terminal: <code>talkbyte-bridge start</code></li>
        <li>Volte a esta página e selecione Solicitar diagnóstico. Depois aprove no computador, em outro terminal: <code>talkbyte-bridge review-session</code></li>
      </ol>
    </div>`}
    <ul>${linked.map(device => `<li>${escapeHtml(device.name)}
      <form action="/remote/start${scope}" method="post">
        <input type="hidden" name="id" value="${device.id}"><button>Solicitar diagnóstico</button>
      </form></li>`).join('')}</ul>
    <h2>Histórico</h2>
    ${sessions.length ? '' : '<p>Nenhum diagnóstico solicitado.</p>'}
    <ul>${sessions.map(session => `<li><a href="/remote${scope}&amp;session=${session.id}">${escapeHtml(session.name)}</a>
      <span ${active?.id === session.id ? 'id="remote-state"' : ''}>${remoteLabels[session.state]}</span>
      ${['pending', 'running'].includes(session.state) ? `<form action="/remote/cancel${scope}" method="post">
        <input type="hidden" name="id" value="${session.id}"><button>Cancelar sessão</button>
      </form>` : ''}</li>`).join('')}</ul>
    ${active ? `<section data-remote-events="/remote/events${scope}&amp;v=${revision}&amp;session=${active.id}">
      <h2>Eventos da sessão</h2><p id="remote-connection" role="status"></p><ol aria-live="polite"></ol>
    </section><script src="/remote.js" defer></script>` : ''}
  </main>`);
}

export function feedPage(data: Awaited<ReturnType<typeof listFeed>>, filter: FeedFilter, status = '', desktop = false) {
  const { entries, sources, history, previous, next } = data;
  const pageUrl = (cursor: string) => '/feed?' + new URLSearchParams({
    q: filter.query, category: filter.category, favorites: filter.favorite ? '1' : '0'
  }) + (cursor ? '&' + cursor : '');
  return page('Fontes', `<main id="main-content" tabindex="-1" class="access-panel feed">
    <header class="feed-title">${brand}<nav aria-label="Feed"><a href="/posts">Feed</a><a href="/posts/saved">Salvos</a><a href="/posts/people">Pessoas</a>
      <a href="/posts/profile">Meu perfil</a><a href="/feed" aria-current="page">Fontes</a><a href="/">Voltar ao workspace</a></nav></header>
    <div class="feed-title"><h1>Fontes (RSS e Atom)</h1><a href="/feed/favorites.json">Exportar favoritos em JSON</a></div>
    <p class="feed-info">Biblioteca privada · Só você vê estas importações. Os horários indicam quando os itens foram importados.</p>
    <div class="feed-grid">
    <section class="reading">
    <details class="publish" ${!entries.length || status ? 'open' : ''}>
    <summary>${icon('feed')} Importar publicações <small>RSS / Atom</small></summary>
    <form action="/feed" method="post" enctype="multipart/form-data">
      <label>Fonte<select name="source"><option value="">Sem fonte</option>${sources.map(source =>
        `<option value="${source.id}">${escapeHtml(source.name)}</option>`).join('')}</select></label>
      <label>Formato<select name="format"><option value="rss">RSS</option><option value="atom">Atom</option></select></label>
      <label class="wide">Arquivo do feed (.xml, até 32 KB, UTF-8)<input type="file" name="file" accept=".xml,.rss,.atom,application/rss+xml,application/atom+xml,application/xml,text/xml"></label>
      <label>Ou cole o XML do feed<textarea name="rss" rows="6" maxlength="20000" aria-describedby="feed-file-help"></textarea></label>
      <small id="feed-file-help">Se você escolher um arquivo, o texto colado é ignorado. O TalkByte não busca nada na internet.</small>
      <button>Importar publicações</button>
    </form>
    </details>
    <p role="status" data-feedback>${escapeHtml(status)}</p>
    <h2>Publicações</h2>
    <form action="/feed" method="get">
      <label>Categoria<select name="category"><option value="">Todas</option>${[...new Set(sources.map(item => item.category).filter(Boolean))].map(category =>
        `<option value="${escapeHtml(category)}" ${filter.category === category ? 'selected' : ''}>${escapeHtml(category)}</option>`).join('')}</select></label>
      <label>Buscar<input name="q" maxlength="120" value="${escapeHtml(filter.query)}"></label>
      <label><input name="favorites" type="checkbox" value="1" ${filter.favorite ? 'checked' : ''}>Só favoritos</label>
      <button>Filtrar</button>
    </form>
    ${entries.length ? entries.map(entry => {
      const domain = new URL(entry.url).hostname;
      const source = entry.source_name || domain;
      return `<article class="post">${avatar(source)}
        <div><strong>${escapeHtml(source)}</strong>
          <time datetime="${entry.imported_at.toISOString()}">Importado em ${dateFormatter.format(entry.imported_at)}</time>
          <h3>${desktop ? escapeHtml(entry.title) : `<a rel="noreferrer noopener" href="${escapeHtml(entry.url)}">${escapeHtml(entry.title)}</a>`}</h3>
          ${entry.source_name ? `<small>${escapeHtml(domain)}</small>` : ''}
          ${desktop ? '<button type="button" data-copy-url>Copiar link para abrir no navegador</button><small role="status"></small>' : ''}
          <form action="/feed/favorite" method="post">
            <input name="url" type="hidden" value="${escapeHtml(entry.url)}">
            <button name="favorite" aria-pressed="${entry.favorite}" value="${entry.favorite ? '0' : '1'}">${entry.favorite ? '★ Remover favorito' : '☆ Favoritar'}</button>
          </form>
        </div></article>`;
    }).join('') : '<p>Nenhuma publicação encontrada. Importe um feed ou revise os filtros.</p>'}
    ${previous !== undefined ? `<a href="${escapeHtml(pageUrl(previous))}">Página anterior</a>` : ''}
    ${next ? `<a href="${escapeHtml(pageUrl(next))}">Próxima página</a>` : ''}
    </section>
    <div class="sources"><h2>Fontes</h2><p class="feed-info">Organize as importações por origem e categoria. A atualização é manual.</p>
    <form action="/feed/sources" method="post">
      <label>Nome<input name="name" maxlength="80" required></label>
      <label>Categoria<input name="category" maxlength="60"></label>
      <button>Cadastrar fonte</button>
    </form>
    ${sources.length ? `<ul>${sources.map(source => `<li>${escapeHtml(source.name)}
      ${source.category ? `· ${escapeHtml(source.category)}` : ''}
      <form action="/feed/remove-source" method="post" data-confirm="Remover esta fonte? As publicações importadas serão mantidas.">
        <input name="id" type="hidden" value="${source.id}"><button>Remover fonte</button>
      </form></li>`).join('')}</ul>` : '<p>Nenhuma fonte cadastrada.</p>'}
    <h2>Histórico de importações</h2>
    <ul>${history.map(item => `<li>${escapeHtml(item.source_name ?? 'Sem fonte')} ·
      ${item.added} novas · ${dateFormatter.format(item.imported_at)}</li>`).join('')}</ul>
    </div></div>
  </main>`);
}

export type PhotoView = { account: string; current: boolean; animated: boolean; error?: string; notice?: string };

// Foto de perfil: envio e remoção por formulário comum (funciona sem script). A prévia (avatar.js) é um quadro parado.
function photoSection(me: Profile, photo: PhotoView) {
  return `<section id="foto" aria-labelledby="photo-title">
          <h2 id="photo-title">Foto de perfil</h2>
          ${photo.error ? `<p class="error" role="alert">${escapeHtml(photo.error)}</p>` : ''}${photo.notice ? `<p role="status">${escapeHtml(photo.notice)}</p>` : ''}
          <div class="photo-now">${avatar(me.name, photo.account)}<canvas data-photo-preview width="192" height="192" hidden role="img" aria-label="Prévia da foto escolhida"></canvas>
            <p>${photo.current ? photo.animated ? 'Sua foto é um GIF animado. Ele aparece parado.' : 'Esta é a sua foto atual.' : 'Você ainda não tem foto. Aparece a inicial do seu nome.'}</p></div>
          <form method="post" action="/profile/photo" enctype="multipart/form-data">
            <label>Escolher imagem<input type="file" name="photo" accept="image/png,image/jpeg,image/webp,image/gif" required data-photo-input aria-describedby="photo-help"></label>
            <small id="photo-help">PNG, JPEG, WebP ou GIF. GIF até 3 MB e 1024 pixels por lado. Foto parada grande é reduzida no seu navegador antes do envio (sem JavaScript: até 1 MB). <strong>O GIF só se mexe enquanto você fala numa ligação.</strong> Quem pode ver você no TalkByte vê a foto.</small>
            <p role="status" data-photo-status></p>
            <button>Salvar foto</button>
          </form>
          ${photo.current ? '<form method="post" action="/profile/photo/remove"><button class="secondary danger">Remover foto</button></form>' : ''}
        </section>`;
}

// `status`: seção do próprio status (status-views.ts); `foundStatus`: linha já escapada do status da pessoa encontrada.
export function profilePage(me: Profile, found?: Pick<Profile, 'name' | 'username' | 'public_code'> & { id?: string } | null, photo?: PhotoView, status = '', foundStatus = '') {
  return page('Perfil e pessoas', `<main id="main-content" class="access-panel profile" tabindex="-1">
    <header class="feed-title">${brand}<nav aria-label="Navegação"><a href="/">Voltar ao workspace</a></nav></header>
    <h1>Perfil e pessoas</h1><p><a href="/settings">Configurações de aparência</a></p>
    <div class="profile-grid">
      ${photo ? photoSection(me, photo) : ''}
      <section aria-labelledby="my-profile">
        <h2 id="my-profile">@${escapeHtml(me.username)}</h2>
        <form method="post" action="/profile">
          ${identityFields(me)}
          <button>Salvar perfil</button>
        </form>
        ${status}
      </section>
      <div>
        <section aria-labelledby="my-code">
          <h2 id="my-code">Código público</h2>
          <small id="code-help">Seu código é fixo, mesmo ao editar o nome de usuário. Use-o para ser encontrado, nunca como senha.</small>
          <div class="profile-code">
            <input id="public-code" aria-labelledby="my-code" aria-describedby="code-help" readonly value="${escapeHtml(me.public_code)}">
            <button class="secondary" type="button" data-copy-profile hidden>Copiar código</button>
          </div>
          <small role="status" data-copy-status></small>
        </section>
        <section id="people" aria-labelledby="people-title">
          <h2 id="people-title">${icon('people')} Encontrar pessoas</h2>
          <form method="get" action="/profile#people">
            <label>Buscar por<select name="by"><option value="name">Usuário</option><option value="code">Código público</option></select></label>
            <label>Valor exato<input name="q" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="30" required aria-describedby="search-help"></label>
            <small id="search-help">Use o usuário sem @ ou o código de 11 caracteres. Só aparecem perfis que permitem a busca.</small>
            <button>Buscar</button>
          </form>
          ${found === undefined ? '' : found ? `<div role="status" class="profile-result">
            ${avatar(found.name, found.id)}<div><strong>${escapeHtml(found.name)}</strong>
            <div>@${escapeHtml(found.username)}</div><small>Código público · ${escapeHtml(found.public_code)}</small>${foundStatus}</div>
          </div>` : '<p role="status">Nenhum perfil público encontrado.</p>'}
        </section>
      </div>
    </div>
  </main>`);
}

function miniature(id: string) {
  return `<span class="sample" data-theme="${id}">
    <span class="sample-nav"><b>&gt;_</b><i></i><i></i><i></i></span>
    <span class="sample-chat"><b># geral</b><i></i><i></i><span></span></span>
  </span>`;
}

const homeChoices: [string, string, string][] = [
  ['workspace', 'Workspace', 'Abre o último canal do workspace ativo, como sempre.'],
  ['dashboard', 'Dashboard', 'Resumo de mensagens, menções, comunidades e Feed.']
];

// Só no app de computador (desktop-backup.js). Lista, datas e ações vêm do aplicativo; restaurar confirma numa janela dele.
const backupSection = `<section class="data-zone" id="backups" data-desktop-backup aria-labelledby="backups-title">
      <h2 id="backups-title">Backups deste computador</h2>
      <p>Uma cópia por dia com o TalkByte aberto e outra antes de cada atualização, guardadas por até 35 dias. Elas ficam neste mesmo computador: protegem contra atualização com problema, banco corrompido e engano, mas não contra perda ou roubo do disco. A chave da verificação em duas etapas não vai dentro delas.</p>
      <p data-backup-warning role="status" hidden></p>
      <p class="backup-actions"><button type="button" data-backup-create>Fazer backup agora</button>
        <button type="button" class="secondary" data-backup-open>Abrir pasta</button></p>
      <p data-backup-status role="status">Conferindo os backups…</p>
      <p data-backup-error role="alert"></p>
      <ul data-backup-list></ul>
    </section>
    <script src="/desktop-backup.js" defer></script>`;

export function settingsPage(selected: Theme, saved: boolean, logo = false, options: { backups?: boolean; home?: string; homeSaved?: boolean; presenceHidden?: boolean; presenceSaved?: boolean; github?: boolean; exportError?: string; exportCode?: boolean; exportStepUp?: string; security?: string; danger?: string; passkeyScript?: boolean } = {}) {
  return page('Configurações', `<main id="main-content" class="access-panel settings" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="/">Voltar ao workspace</a></nav></header>
    <h1>Configurações</h1>
    <p><a href="/profile#foto">Foto de perfil</a></p>
    <form method="post" action="/settings">
      <fieldset><legend>Aparência</legend>
        <p>Escolha o tema da sua conta. Ele acompanha você em todos os workspaces.</p>
        <div class="themes">${Object.entries(themes).map(([id, theme]) => `
          <label class="theme-choice">
            <input type="radio" name="theme" value="${id}" required ${id === selected ? 'checked' : ''}>
            <strong>${theme.name}</strong>
            <span aria-hidden="true" class="theme-preview">
              ${id === 'system' ? miniature('light') + miniature('classic') : miniature(id)}
            </span>
            <small>${theme.detail}</small>
          </label>`).join('')}
        </div>
      </fieldset>
      <button>Salvar tema</button>
      ${saved ? '<span role="status">Tema salvo.</span>' : ''}
    </form>
    <form method="post" action="/settings/home">
      <fieldset><legend>Tela inicial</legend>
        <p>Escolha o que abre ao entrar e ao selecionar a marca TalkByte. Links diretos para canais e workspaces não mudam.</p>
        <div class="home-choices">${homeChoices.map(([id, name, detail]) => `
          <label class="theme-choice">
            <input type="radio" name="home" value="${id}" required ${id === (options.home ?? 'workspace') ? 'checked' : ''}>
            <strong>${name}</strong><small>${detail}</small>
          </label>`).join('')}
        </div>
      </fieldset>
      <button>Salvar tela inicial</button>
      ${options.homeSaved ? '<span role="status">Tela inicial salva.</span>' : ''}
    </form>
    <form method="post" action="/settings/presence">
      <fieldset><legend>Presença</legend>
        <p>Mostra "online" e "digitando" aos membros do workspace que estão na mesma sala. Nada fica gravado: o aviso some quando a tela fecha. Se você ocultar, ninguém vê você online ou digitando e você também não vê os avisos dos outros.</p>
        <div class="home-choices">
          <label class="theme-choice"><input type="radio" name="presence" value="visible" required ${options.presenceHidden ? '' : 'checked'}>
            <strong>Aparecer online</strong><small>Membros veem que você está na sala.</small></label>
          <label class="theme-choice"><input type="radio" name="presence" value="hidden" required ${options.presenceHidden ? 'checked' : ''}>
            <strong>Ficar oculto</strong><small>Sem presença e sem aviso de digitação, nos dois sentidos.</small></label>
        </div>
      </fieldset>
      <button>Salvar presença</button>
      ${options.presenceSaved ? '<span role="status">Presença salva.</span>' : ''}
    </form>
    <section class="data-zone" aria-labelledby="privacy-link-title">
      <h2 id="privacy-link-title">Privacidade e segurança</h2>
      <p>Meus dados, preferências e histórico, sessões ativas, solicitações LGPD e documentos legais. Gratuito, em qualquer plano.</p>
      <p><a href="/settings/privacy">Abrir a central de privacidade</a> · <a href="/privacidade">Canal público de privacidade</a></p>
      <p><a href="/settings/notifications">Notificações e avisos de limite</a></p>
    </section>
    ${options.security ?? ''}
    <section class="data-zone" id="export" aria-labelledby="export-title">
      <h2 id="export-title">Seus dados</h2>
      <p>Baixe um arquivo JSON com o que é da sua conta: perfil, mensagens que você escreveu, publicações, comentários, seguidores, preferências, dispositivos e datas das sessões. Não inclui senhas, tokens nem dados de outras pessoas, só o nome público de quem aparece nas suas conversas. Até 3 downloads por hora.</p>
      <form method="post" action="/settings/export">
        <fieldset><legend>Tipo de arquivo</legend>
          <label><input type="radio" name="mode" value="access" checked> Acesso completo (art. 18, II): tudo o que a conta tem, inclusive registros de segurança e de privacidade</label>
          <label><input type="radio" name="mode" value="portability"> Portabilidade (art. 18, V): só o que você forneceu ou produziu, para levar a outro serviço</label>
        </fieldset>
        <details><summary>Escolher partes (sem marcar nada, entram todas)</summary>
          <fieldset><legend>Partes do arquivo</legend>${exportSections.map(name => `
            <label><input type="checkbox" name="section" value="${name}"> ${escapeHtml(exportLabels[name] ?? name)}${portableSections.includes(name) ? '' : ' <small>(só no acesso completo)</small>'}</label>`).join('')}
          </fieldset></details>
        <label>Senha atual<input type="password" name="password" autocomplete="current-password" required maxlength="128"${options.exportError ? ' aria-describedby="export-error"' : ''}></label>
        ${options.exportCode ? `<label>Código do aplicativo ou de recuperação<input name="code" autocomplete="one-time-code" required maxlength="24" spellcheck="false"></label>
        ${options.exportStepUp ?? ''}` : ''}
        <button>Baixar meus dados</button>
        ${options.exportError ? `<p id="export-error" class="error" role="alert">${escapeHtml(options.exportError)}</p>` : ''}
      </form>
    </section>
    ${options.backups ? backupSection : ''}
    ${options.danger ?? ''}
    <section class="device-appearance" data-device-appearance hidden aria-labelledby="device-title">
      <h2 id="device-title">Só neste aparelho</h2>
      <p>Estas escolhas ficam guardadas apenas neste navegador e valem mais que o tema da conta. Não mudam a conta nem outros aparelhos.</p>
      <div class="device-fields">
        <label>Tema deste aparelho
          <select name="device-theme">
            <option value="account">Seguir a conta</option>${Object.entries(themes).map(([id, theme]) => `
            <option value="${id}">${theme.name}</option>`).join('')}
          </select></label>
        <label>Tamanho da fonte
          <select name="device-size">
            <option value="default">Padrão</option><option value="large">Grande</option><option value="larger">Maior</option>
          </select></label>
        <label>Densidade
          <select name="device-density">
            <option value="comfortable">Confortável</option><option value="compact">Compacta</option>
          </select></label>
        <label>Animações
          <select name="device-motion">
            <option value="system">Seguir o sistema</option><option value="reduce">Reduzir</option>
          </select></label>
      </div>
      <button type="button" class="secondary" data-follow-account>Voltar a seguir a conta</button>
      <span role="status"></span>
    </section>
    <footer class="signature">Feito por ${logo
      ? '<span class="seal"><img src="/brand/cezbyte.png" alt="Cezbyte" width="96" height="32"></span>'
      : '<span>Cezbyte</span>'}</footer>
  </main>`, options.passkeyScript ? ['/settings-device.js', '/passkey.js'] : '/settings-device.js');
}
