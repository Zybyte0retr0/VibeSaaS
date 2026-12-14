import { themes, type Theme } from './themes.ts';
import qrcode from 'qrcode-generator';
import { authorGroup } from './live.ts';
import type { FeedFilter, listFeed } from './feed.ts';
import type { RemoteSession, RemoteState } from './remote-sessions.ts';
import type { BridgeRequest } from './bridge-requests.ts';
import type { Device } from './bridge.ts';
import type { DirectContact } from './direct.ts';
import type { ChannelThread } from './threads.ts';
import { hashToken, permits, type Access, type Role, type Viewer } from './auth.ts';
import type { Invite, Member } from './collaboration.ts';
import type { Profile } from './identity.ts';

export type Channel = { id: string; name: string; latest?: string };
export type Message = { id: string; author: string; author_id?: string; body: string; created_at: Date };

const entities: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
};
export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => entities[character]);

export const brand = '<a class="brand" href="/"><span>&gt;_</span>TalkByte</a>';

export function page(title: string, content: string, script = '') {
  return (theme: Theme) => `<!doctype html>
  <html lang="pt-BR" data-theme="${theme}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="theme-color" content="${themes[theme].canvas}">
    <title>${escapeHtml(title)} · TalkByte</title>
    <link rel="manifest" href="/manifest.webmanifest?theme=${theme}">
    ${theme === 'system' ? `<script src="/system-theme.js" data-light="${themes.light.canvas}" data-dark="${themes.classic.canvas}"></script>` : ''}
    <link rel="icon" href="/pwa/icon-192.png" type="image/png">
    <link rel="apple-touch-icon" href="/pwa/icon-180.png">
    <link rel="stylesheet" href="/style.css">
  </head>
  <body>
    <a class="skip-link" href="#main-content">Pular para o conteúdo</a>
    <p class="network-status" data-connection-status role="status"></p>
    ${content}
    <script src="/live.js" defer></script>
    <script src="/panels.js" defer></script>
    <script src="/pwa-client.js" defer></script>${script ? `
    <script src="${script}" defer></script>` : ''}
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
  </div>`;
}

export function authPage(mode: 'login' | 'register', error = '') {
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
        ${register ? identityFields() : ''}
        <label>E-mail<input name="email" type="email" autocomplete="email" required maxlength="254"></label>
        <label>Senha<input name="password" type="password" autocomplete="${register ? 'new-password' : 'current-password'}" required ${register ? 'minlength="12"' : ''} maxlength="128"></label>
        ${register ? '<small>Use pelo menos 12 caracteres.</small>' : ''}
        <button>${register ? 'Criar workspace' : 'Entrar'}</button>
        <a href="/${register ? 'login' : 'register'}">${register ? 'Já tenho uma conta' : 'Criar conta'}</a>
      </form>
    </section>
  </main>`);
}

const dateFormatter = new Intl.DateTimeFormat('pt-BR', {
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
  send: 'M3 4l18 8-18 8 3-8z M6 12h14'
};
export function icon(key: keyof typeof paths) {
  return `<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[key]}"/></svg>`;
}
export function avatar(name: string) {
  return `<span class="avatar" aria-hidden="true">${escapeHtml(Array.from(name)[0]?.toUpperCase() ?? '')}</span>`;
}
const menu = `<button class="drawer-open" aria-controls="sidebar" aria-expanded="false">${icon('menu')} Menu</button>`;
const closeMenu = `<button class="drawer-close" aria-label="Fechar menu">${icon('close')}</button>`;
const jump = '<a class="mobile-jump" href="#main-content">Ir para a conversa</a>';

// Only group channels the viewer can already read. Prefixes grant no permissions.
function channelGroups(channels: Channel[], active: Channel, channelQuery: string) {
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
  const links = (items: Channel[]) => items.map(channel => `<a data-switch data-channel="${escapeHtml(channel.name)}" data-room="${channel.id}" data-latest="${channel.latest ?? 0}" href="/?channel=${channel.id}${channelQuery}" ${channel.id === active.id ? 'aria-current="page"' : ''}><span>#</span> ${escapeHtml(channel.name)}</a>`).join('');
  return links(loose) + Array.from(groups, ([prefix, group]) => group.length < 2 ? '' :
    `<details class="channel-group" open><summary>${escapeHtml(prefix)} <small>${group.length}</small></summary>${links(group)}</details>`
  ).join('');
}

export function workspacePage(viewer: Viewer, access: Access, channels: Channel[], active: Channel, messages: Message[], error = '', scope = '') {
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
      <nav aria-label="Atalhos">
        ${permits(access.role, 'write') ? `<a data-switch href="/direct?workspace=${access.workspace_id}">${icon('chat')}Mensagens diretas</a>` : ''}
        <a href="/workspaces">${icon('people')}Workspaces</a>
        <a href="/settings">${icon('screen')}Configurações</a>
        <a href="/feed">${icon('feed')}Feed</a>
        <a href="/communities">${icon('people')}Comunidades</a>
        ${permits(access.role, 'manage') ? `<a href="/devices?workspace=${access.workspace_id}">${icon('screen')}Dispositivos</a>
        <a href="/mobile?workspace=${access.workspace_id}">${icon('screen')}Meus computadores</a>
        <a href="/remote?workspace=${access.workspace_id}">${icon('terminal')}Remote Control</a>` : ''}
        ${permits(access.role, 'members') ? `<a href="/access?workspace=${access.workspace_id}">${icon('people')}Gerenciar acesso</a>` : ''}
      </nav>
      <details><summary>Aceitar convite</summary>
        <form method="post" action="/invites/accept">
          <label>Código<input name="code" required maxlength="43" autocomplete="off"></label>
          <button>Participar</button>
        </form>
      </details>
      <nav aria-label="Canais">
        <h2>Canais</h2>
        <input type="search" class="channel-search" aria-label="Filtrar canais" placeholder="Filtrar canais" autocomplete="off">
        <small data-filter-info role="status"></small>
        ${channelGroups(channels, active, channelQuery)}
      </nav>
      ${permits(access.role, 'channels') ? `<form class="channel-form" method="post" action="/channels${actionQuery}">
        <label>Novo canal<input name="name" required maxlength="40" placeholder="ex. produto"></label>
        <button aria-label="Criar canal">+</button>
      </form>` : ''}
      </div>
      <footer><a href="/profile">${avatar(viewer.name)}<span>${escapeHtml(viewer.name)}<small>Perfil e pessoas</small></span></a><form method="post" action="/logout"><button>Sair</button></form></footer>
    </aside>
    <main id="main-content" tabindex="-1" class="conversation">
      <header>${menu}<h1><span>#</span> ${escapeHtml(active.name)}</h1></header>
      ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
      <div class="live-status" role="status"></div>
      <section tabindex="0" class="history" aria-label="Últimas mensagens" aria-live="polite"
        data-events="/events?channel=${active.id}${channelQuery}&amp;v=${scope}&amp;after=${messages.at(-1)?.id ?? '0'}"
        data-thread-base="${threadBase}">
        ${messages.length ? messages.map(message => messageArticle(message, `${threadBase}&amp;message=${message.id}`)).join('') : '<div class="empty"><span aria-hidden="true">#</span><h2>Comece a conversa</h2><p>Envie a primeira mensagem neste canal.</p></div>'}
      </section>
      ${permits(access.role, 'write') ? `<form class="composer" id="composer" method="post" action="/messages${actionQuery}">
        <input type="hidden" name="channel" value="${active.id}">
        <label>Mensagem<textarea name="body" required maxlength="2000" rows="1" placeholder="Mensagem em #${escapeHtml(active.name)}"></textarea></label>
        <button>${icon('send')}Enviar</button>
      </form>` : '<p class="read-only">Seu papel permite ler mensagens.</p>'}
    </main>

  </div>`);
}

function messageArticle(message: Message, threadLink?: string) {
  return `<article data-id="${message.id}" data-group="${authorGroup(message.author_id)}">
    ${avatar(message.author)}
    <div class="message"><strong>${escapeHtml(message.author)}</strong>
      <time datetime="${message.created_at.toISOString()}">${dateFormatter.format(message.created_at)}</time>
      <p>${escapeHtml(message.body)}</p>
      ${threadLink ? `<a href="${threadLink}">Abrir thread</a>` : ''}
    </div>
  </article>`;
}

export function threadPage(access: Access, thread: ChannelThread, archive: boolean, revision: string) {
  const scope = `?workspace=${access.workspace_id}&amp;channel=${thread.channel.id}&amp;message=${thread.parent.id}`;
  const live = archive ? '' : `aria-live="polite" data-events="/threads/events${scope}&amp;v=${revision}&amp;after=${thread.replies.at(-1)?.id ?? '0'}"`;
  return page(`Thread em #${thread.channel.name}`, `<div class="workspace">
    <aside id="sidebar" aria-label="Navegação">
      <div class="side-title">${brand}${closeMenu}</div>
      <div class="options" tabindex="0">
      <a href="/?workspace=${access.workspace_id}&amp;channel=${thread.channel.id}">Voltar ao canal</a>
      </div>
      <footer><a href="/profile">${icon('user')}Perfil e pessoas</a></footer>
    </aside>
    <main id="main-content" tabindex="-1" class="conversation">
      <header>${menu}<h1>Thread em #${escapeHtml(thread.channel.name)}</h1></header>
      ${archive ? `<p><a href="/threads${scope}">Voltar às respostas recentes</a></p>` : '<div class="live-status" role="status"></div>'}
      <section tabindex="0" class="history" aria-label="Mensagem original e respostas" ${live}>
        <h2>Mensagem original</h2>
        ${messageArticle(thread.parent)}
        <h2>Respostas <span data-reply-count="${thread.total}">(${numberFormatter.format(BigInt(thread.total))})</span></h2>
        ${thread.older ? `<p><a href="/threads${scope}&amp;before=${thread.older}">Respostas anteriores</a></p>` : ''}
        ${thread.replies.length ? thread.replies.map(message => messageArticle(message)).join('') :
          '<p class="empty">Nenhuma resposta nesta página.</p>'}
      </section>
      ${archive ? '' : `${permits(access.role, 'write') ? `<form class="composer" id="composer" method="post" action="/threads/reply${scope}&amp;v=${revision}">
        <label>Resposta<textarea name="body" required maxlength="2000" rows="1" placeholder="Escreva uma mensagem"></textarea></label>
        <button>Responder</button>
      </form>` : '<p class="read-only">Seu papel permite ler respostas.</p>'}
      `}
    </main>
  </div>`);
}

type DirectThread = { id: string; peer: string; messages: Message[]; older?: string; archive: boolean };

export function directPage(
  access: Access, contacts: DirectContact[], conversations: DirectContact[], filter: string, scope: string, thread?: DirectThread
) {
  const query = `?workspace=${access.workspace_id}`;
  const inbox = `/direct${query}`;
  const selected = thread ? `${inbox}&amp;conversation=${thread.id}` : inbox;
  return page('Mensagens diretas', `<div class="workspace" data-scope="${scope}">
    <aside id="sidebar" aria-label="Navegação">
      <div class="side-title">${brand}${closeMenu}</div>
      <div class="options" tabindex="0" role="region" aria-label="Opções de conversa">
      ${jump}
      <a data-switch href="/${query}">← Voltar ao workspace</a>
      <nav aria-label="Conversas diretas">
        <h2>Conversas</h2>
        ${conversations.map(item => `<a data-switch data-room="${item.id}" data-latest="${item.latest ?? 0}" href="${inbox}&amp;conversation=${item.id}" ${thread?.id === item.id ? 'aria-current="page"' : ''}>${avatar(item.name)}${escapeHtml(item.name)}</a>`).join('')}
      </nav>
      <form action="/direct" method="get">
        <input name="workspace" type="hidden" value="${access.workspace_id}">
        <label>Buscar membro<input name="q" maxlength="80" value="${escapeHtml(filter)}"></label>
        <button>Buscar</button>
      </form>
      ${contacts.length ? `<form action="/direct/start${query}&amp;v=${scope}" method="post">
        <label>Membro<select name="peer" required>${contacts.map(contact =>
          `<option value="${contact.id}">${escapeHtml(contact.name)}</option>`).join('')}</select></label>
        <button>Abrir conversa</button>
      </form>` : '<p>Nenhum membro disponível.</p>'}
      </div>
      <footer><a href="/profile">${icon('user')}Perfil e pessoas</a></footer>
    </aside>
    <main id="main-content" tabindex="-1" class="conversation">
      <header>${menu}<h1>${thread ? escapeHtml(thread.peer) : 'Mensagens diretas'}</h1></header>
      ${thread ? `
        ${thread.archive ? `<p><a href="${selected}">Voltar às mensagens recentes</a></p>` : '<div class="live-status" role="status"></div>'}
        <section tabindex="0" class="history" aria-label="Histórico de mensagens" ${thread.archive ? '' :
          `aria-live="polite" data-events="/direct/events${query}&amp;v=${scope}&amp;conversation=${thread.id}&amp;after=${thread.messages.at(-1)?.id ?? '0'}"`}>
          ${thread.older ? `<a href="${selected}&amp;before=${thread.older}">Mensagens anteriores</a>` : ''}
          ${thread.messages.length ? thread.messages.map(message => messageArticle(message)).join('') :
            '<p class="empty">Nenhuma mensagem nesta página.</p>'}
        </section>
        ${thread.archive ? '' : `<form class="composer" id="composer" method="post" action="/direct/send${query}&amp;v=${scope}">
          <input name="conversation" type="hidden" value="${thread.id}">
          <label>Mensagem<textarea name="body" required maxlength="2000" rows="1" placeholder="Escreva uma mensagem"></textarea></label>
          <button>${icon('send')}Enviar</button>
        </form>`}
      ` : '<section tabindex="0" class="history"><p>Escolha uma conversa ou abra uma com outro membro do workspace.</p></section>'}
    </main>
  </div>`);
}

const roleLabels: Record<Role, string> = {
  owner: 'Proprietário', administrator: 'Administrador', member: 'Membro', guest: 'Convidado'
};
const stateLabels: Record<Invite['state'], string> = {
  active: 'Ativo', expired: 'Expirado', revoked: 'Revogado', used: 'Usado'
};

export function workspacesPage(viewer: Viewer) {
  const active = viewer.active;
  return page('Workspaces', `<main id="main-content" class="access-panel spaces" tabindex="-1">
    <header>${brand}<a href="/settings">Configurações</a></header>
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

export function accessPage(access: Access, revision: string, data: { invites: Invite[]; members: Member[] }, code?: string) {
  const query = `?workspace=${access.workspace_id}`;
  const action = query + '&amp;v=' + revision;
  const options = ['member','guest',...(access.role === 'owner' ? ['administrator'] : [])] as Role[];
  const choices = (except?: Role) => options.filter(role => role !== except)
    .map(role => `<option value="${role}">${roleLabels[role]}</option>`).join('');
  return page('Gerenciar acesso', `<main id="main-content" tabindex="-1" class="access-panel">
    ${brand}
    <p><a href="/${query}">Voltar ao workspace</a></p>
    <h1>Gerenciar acesso</h1>
    <p>${escapeHtml(access.workspace_name)}</p>
    <form action="/access/invites${action}" method="post">
      <label>Papel<select name="role">
        ${choices()}
      </select></label>
      <button>Criar convite</button>
    </form>
    ${code ? `<p>Compartilhe este código de uso único. Ele expira em 24 horas.</p>
      <label>Código do convite<input name="invite-code" readonly value="${code}"></label>` : ''}
    <h2>Convites</h2>
    <ul>${data.invites.map(invite => `<li>${roleLabels[invite.role]} · ${stateLabels[invite.state]} · ${dateFormatter.format(invite.expires_at)}
      ${invite.state === 'active' ? revoke('invite', invite.id, action) : ''}</li>`).join('')}</ul>
    <h2>Membros</h2>
    <ul>${data.members.map(member => `<li><div><strong>${escapeHtml(member.name)}</strong> · @${escapeHtml(member.username)} · ${roleLabels[member.role]}</div>
      <form action="/access/role${action}" method="post" data-confirm="Alterar o papel e encerrar os acessos anteriores?">
        <input type="hidden" name="id" value="${member.id}">
        <label>Novo papel<select name="role">${choices(member.role)}</select></label>
        <button>Alterar papel</button>
      </form>
      ${revoke('member', member.id, action)}</li>`).join('')}</ul>
  </main>`);
}

function revoke(kind: 'invite' | 'member', id: string, query: string) {
  return `<form action="/access/revoke-${kind}${query}" method="post" data-confirm="${kind === 'invite' ? 'Revogar este convite?' : 'Remover esta pessoa do workspace?'}">
    <input type="hidden" name="id" value="${id}">
    <button>${kind === 'invite' ? 'Revogar convite' : 'Revogar acesso'}</button>
  </form>`;
}

export function devicesPage(access: Access, devices: Device[], requests: BridgeRequest[], pair?: { code: string; expires: number }, desktop = false) {
  const query = `?workspace=${access.workspace_id}`;
  return page('Dispositivos', `<main id="main-content" tabindex="-1" class="access-panel devices">
    <header>${brand}<a href="/${query}">← Workspace</a></header>
    <h1>Dispositivos</h1>
    <section class="pair-panel">
      <h2>${icon('screen')} Conectar o TalkByte Bridge</h2>
      ${desktop ? '<p class="warning">A janela local aceita apenas este aplicativo. Para vincular outro computador, abra Dispositivos no TalkByte web do seu servidor privado. Selecione Gerar código de pareamento lá e substitua ORIGEM pelo endereço do servidor.</p>' : `
      <form action="/devices/pair${query}" method="post"><button>Gerar código de pareamento</button></form>`}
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
    </section>
    <h2>Seus dispositivos</h2>
    ${devices.length ? '' : '<p>Nenhum dispositivo vinculado.</p>'}
    <ul>${devices.map(device => `<li>${icon('screen')}<div class="device-name"><strong>${escapeHtml(device.name)}</strong>
      <small>${device.revoked_at ? 'Revogado' : 'Vinculado'} · Último contato ${dateFormatter.format(device.last_seen_at)}</small></div>
      ${device.revoked_at ? '' : `${desktop ? '' : `<form action="/mobile/code${query}" method="post">
        <input type="hidden" name="id" value="${device.id}"><button>Vincular celular</button></form>`}
      <form action="/devices/status${query}" method="post">
        <input type="hidden" name="id" value="${device.id}"><button>Solicitar confirmação</button>
      </form><form action="/devices/revoke${query}" method="post" data-confirm="Revogar o acesso deste dispositivo e interromper as sessões?">
        <input type="hidden" name="id" value="${device.id}"><button class="secondary">Revogar dispositivo</button>
      </form>`}</li>`).join('')}</ul>
    <h2>Solicitações de confirmação</h2>
    ${requests.length ? '' : '<p>Nenhuma solicitação registrada.</p>'}
    <ul>${requests.map(request => `<li>${escapeHtml(request.name)} · ${requestLabels[request.state]}
      ${request.state === 'pending' ? `<form action="/devices/cancel-request${query}" method="post">
        <input type="hidden" name="id" value="${request.id}"><button>Cancelar solicitação</button>
      </form>` : ''}</li>`).join('')}</ul>
  </main>`);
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
  return page('Remote Control', `<main id="main-content" tabindex="-1" class="access-panel">
    ${brand}
    <p><a href="/${scope}">Voltar ao workspace</a></p>
    <h1>Remote Control</h1>
    <p><a href="/integrations${scope}">Integrações de IA</a> · <a href="/agent${scope}">Conversas de IA e limites</a></p>
    <p>Solicite um diagnóstico de um dispositivo pareado. A operação depende da aprovação no Bridge.</p>
    <h2>Dispositivos</h2>
    <ul>${devices.filter(device => !device.revoked_at).map(device => `<li>${escapeHtml(device.name)}
      <form action="/remote/start${scope}" method="post">
        <input type="hidden" name="id" value="${device.id}"><button>Solicitar diagnóstico</button>
      </form></li>`).join('')}</ul>
    <h2>Histórico</h2>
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
  const { entries, sources, history, more } = data;
  const pageUrl = (page: number) => '/feed?' + new URLSearchParams({
    q: filter.query, category: filter.category, favorites: filter.favorite ? '1' : '0', page: String(page)
  });
  return page('Feed', `<main id="main-content" tabindex="-1" class="access-panel feed">
    <header>${brand}<a href="/">← Workspace</a></header>
    <div class="feed-title"><h1>Feed</h1><a href="/feed/favorites.json">Exportar favoritos em JSON</a></div>
    <p class="feed-info">Biblioteca privada · Só você vê estas importações. Os horários indicam quando os itens foram importados.</p>
    <div class="feed-grid">
    <section class="reading">
    <details class="publish" ${!entries.length || status ? 'open' : ''}>
    <summary>${icon('feed')} Importar publicações <small>RSS / Atom</small></summary>
    <form action="/feed" method="post">
      <label>Fonte<select name="source"><option value="">Sem fonte</option>${sources.map(source =>
        `<option value="${source.id}">${escapeHtml(source.name)}</option>`).join('')}</select></label>
      <label>Formato<select name="format"><option value="rss">RSS</option><option value="atom">Atom</option></select></label>
      <label>XML do feed<textarea name="rss" rows="6" maxlength="20000" required></textarea></label>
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
    ${filter.page > 1 ? `<a href="${escapeHtml(pageUrl(filter.page - 1))}">Página anterior</a>` : ''}
    ${more ? `<a href="${escapeHtml(pageUrl(filter.page + 1))}">Próxima página</a>` : ''}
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

const agentStateLabels: Record<string, string> = {
  pending: 'Aguardando aprovação', running: 'Em andamento', cancelling: 'Cancelamento solicitado',
  completed: 'Concluída', cancelled: 'Cancelada no Bridge', denied: 'Recusada',
  failed: 'Falhou', revoked: 'Revogada', expired: 'Expirada', interrupted: 'Resultado desconhecido'
};

function historyPanel(scope:string,chat?:string) {
  if (!chat) return '';
  return `<section data-chat-history="/agent/history${scope}&amp;chat=${chat}">
    <details><summary>Guardar histórico deste chat</summary>
      <p>Desligado por padrão. O prazo escolhido vale apenas para novas mensagens. Desligar apaga o histórico deste chat.</p>
      <form hidden><label>Prazo para novos envios
        <select name="days"><option value="7">7 dias</option><option value="30">30 dias</option><option value="90">90 dias</option></select>
      </label><button>Ativar histórico</button></form>
      <button type="button" data-erase class="secondary" hidden>Desligar e apagar histórico</button>
    </details>
    <p role="status"></p><ol aria-label="Histórico salvo"></ol>
    <script src="/chat-history.js" defer></script>
  </section>`;
}

function approvalPanel(scope:string, chat?:string|null, attempt?:string, base:'/agent'|'/mobile'='/mobile') {
  const query = scope + (chat ? '&amp;chat='+chat : '') + (attempt ? '&amp;attempt='+attempt : '');
  return `<section data-approvals="${query}" data-approvals-list="${base}/approvals" data-approvals-decide="${base}/decide" aria-label="Permissões da IA"></section>
    <p role="status" data-decision></p><script src="/agent-approvals.js" defer></script>`;
}

type Inbox = import('./agent-notices.ts').Inbox;

function noticeRoom(inbox:Inbox) {
  return `<h2>Avisos das IAs</h2>
    <p>Sala privada e somente leitura. Sem sinal da ferramenta, o estado da cota é desconhecido.</p>
    <details id="notifications">
      <summary>Configurações de notificações</summary>
      <form data-preferences>
        <fieldset disabled>
          <legend>Preferências da conta</legend>
          <label><input type="checkbox" name="limitNotices"> Avisos de limite</label>
          <label><input type="checkbox" name="agentDone"> Respostas concluídas</label>
          <label><input type="checkbox" name="mentions"> Menções</label>
          <label><input type="checkbox" name="feeds"> Feeds</label>
          <small>Por enquanto, apenas avisos de limite geram alertas. A sala continua disponível mesmo com os alertas desligados.</small>
          <button type="submit">Salvar preferências</button>
        </fieldset>
        <p role="status" data-pref-status></p>
      </form>
      <p>O alerta deste navegador vale para a sessão atual enquanto uma conversa de IA ou a sala de avisos estiver aberta.</p>
      <button type="button" data-notify disabled>Ativar notificações neste aparelho</button>
      <p role="status" data-permission></p>
    </details>
    ${inbox.reminders.length ? `<section aria-label="Lembretes estimados">
      <h3>Lembretes estimados</h3><p>O horário vem da ferramenta. Só um aviso confirmado indica que a cota voltou.</p>
      ${inbox.reminders.map(r=>`<p>${escapeHtml(r.provider)} · ${escapeHtml(r.device)} · ${escapeHtml(r.model)}
        <time datetime="${new Date(r.resetAt).toISOString()}">${dateFormatter.format(new Date(r.resetAt))}</time>
        <button type="button" data-reminder="${r.connection}" data-model="${escapeHtml(r.model)}"
          data-cycle="${r.cycle}" data-reset="${r.resetAt}" data-requested="${r.requested}">
          ${r.requested ? 'Cancelar lembrete' : 'Lembrar no horário estimado'}</button></p>`).join('')}
      </section>` : ''}
    <ul class="notice-list">${inbox.items.map(a => `<li>
      <strong>${a.kind==='confirmed' ? 'Confirmado · limite restabelecido' : 'Estimado · confira a cota'}</strong>
      <span>${escapeHtml(a.provider)} · ${escapeHtml(a.device)} · ${escapeHtml(a.model)}</span>
      <small>${dateFormatter.format(new Date(a.at))}</small>
      ${a.unread ? `<button type="button" data-read="${a.id}">Marcar como lido</button>` : 'Lido'}</li>`).join('') ||
      '<li>Nenhum retorno de limite informado.</li>'}</ul>
    ${inbox.next ? `<a href="/notices?before=${inbox.next}">Avisos anteriores</a>` : ''}
    <a href="/notices">Ver mais recentes</a>`;
}

export function noticesPage(inbox:Inbox,noticeScope:string) {
  return page('Avisos das IAs',`<main id="main-content" class="access-panel" tabindex="-1">
    ${brand}<a href="/">Workspace</a><h1>Não lidos <b data-unread>${inbox.unread}</b></h1>
    ${noticeRoom(inbox)}
    <p role="status" data-alerts="/api/limit-notices" data-notice-scope="${noticeScope}" data-latest="${inbox.items[0]?.id ?? ''}"></p>
    </main><script src="/limits.js" defer></script>`);
}

export function agentPage(location: string, devices: { id: string; connection:string|null; chat?:string; state?:string; name: string; model: string; folders?:{id:string;label:string}[]; resume?:boolean; confirm?:boolean }[],
  history: { id: string; device_id: string; connection_id:string|null; adapter:string; model: string; state: string; created_at: Date; end_reason?:string|null }[],
  alerts: Inbox, noticeScope:string, selected: string | null, revision: string, session?: {id:string;chat:string|null;sent?:string}) {
  const scope = location.slice('/agent'.length);
  const rooms = new Map<string, string>();
  for (const job of history) rooms.set(job.device_id + '|' + job.model + (job.connection_id ? '|' + job.connection_id : ''), job.adapter + ' · ' + job.model + ' · ' + job.device_id.slice(0, 8));
  for (const d of devices) rooms.set(d.id + '|' + d.model + (d.connection ? '|' + d.connection : ''), d.model + ' · ' + d.name);
  const active = selected ?? rooms.keys().next().value;
  const targets = new Map(devices.map(d => [d.id + '|' + d.model + (d.connection ? '|' + d.connection : ''), d]));
  const target = targets.get(active ?? '');
  const online = target && (!target.state || target.state === 'Online');
  const recent = history.filter(job => job.device_id + '|' + job.model + (job.connection_id ? '|' + job.connection_id : '') === active);
  const limits = active === 'limits';
  return page('Conversas de IA', `<main id="main-content" tabindex="-1" class="access-panel ai-hub">
    ${brand}<p><a href="/remote${scope}">Remote Control</a> / Conversas de IA</p>
    <h1>Suas IAs</h1>
    <div class="ai-grid"><nav aria-label="Conversas de IA">
      <a href="${location}&amp;room=limits" ${limits ? 'aria-current="page"' : ''}>Avisos das IAs <b data-unread>${alerts.unread}</b></a>
      <h2>IAs · Chats privados</h2>
      ${Array.from(rooms, ([key, label]) => `<a href="${location}&amp;room=${encodeURIComponent(key)}" ${key === active ? 'aria-current="page"' : ''}><strong>${escapeHtml(label)}</strong><small>${targets.get(key)?.state ?? (targets.has(key) ? 'Online' : 'Offline')}</small></a>`).join('')}
      <a href="/integrations${scope}">Integrações de IA</a>
      <a href="/devices${scope}">Gerenciar dispositivos</a>
    </nav><section class="ai-chat">
    ${limits ? noticeRoom(alerts)
    : `<h2>${escapeHtml(rooms.get(active ?? '') ?? 'Conecte uma IA')}</h2>
    ${historyPanel(scope,target?.chat)}
    ${target?.resume || target?.confirm ? `<p data-native>${[target.resume ? 'Retomar conversa' : '', target.confirm ? 'Parada confirmada' : ''].filter(Boolean).join(' · ')}</p>` : ''}
    ${online ? `<p>Aprovação no computador a cada mensagem. Claude Code e Codex podem enviar o texto ao provedor externo.</p>
      <form action="/agent/start${scope}" method="post">
      <input type="hidden" name="selection" value="${escapeHtml(active!)}">
      ${target.chat ? `<input type="hidden" name="chat" value="${target.chat}">` : ''}
      ${target.folders?.length ? `<label>Pasta autorizada<select name="folder">
        <option value="">Sem pasta (só texto)</option>
        ${target.folders.map(folder => `<option value="${folder.id}">${escapeHtml(folder.label)}</option>`).join('')}
      </select></label>` : ''}
      <label>Nova mensagem<textarea autocomplete="off" name="prompt" maxlength="4096" rows="4" required></textarea></label>
      <button>Solicitar aprovação</button></form>` : target?.state === 'Ocupado' ? '<p>Ocupado · há uma tentativa em andamento.</p>' : '<p>IA offline. Confira o Bridge e as integrações.</p>'}
    ${session?.sent ? `<p data-sent><strong>Você</strong> ${escapeHtml(session.sent)}</p>` : ''}
    ${session ? `<section data-agent-events="/agent/events${scope}&amp;v=${revision}&amp;session=${session.id}&amp;resume=1${session.chat ? '&amp;chat='+session.chat : ''}">
      <h3>Resposta</h3><p role="status"></p><pre class="agent-output"></pre>
      <form action="/agent/cancel${scope}" method="post">
        <input type="hidden" name="id" value="${session.id}">${session.chat ? `<input type="hidden" name="chat" value="${session.chat}">` : ''}<button>Parar</button>
      </form></section><script src="/agent.js" defer></script>` : ''}
    ${target?.chat ? approvalPanel(scope,target.chat,session?.id,'/agent') : ''}
    <h3>Sessões recentes</h3><p>Solicitações independentes. Sem histórico, o texto é temporário.</p>
    <ul>${recent.map(job => `<li><a href="${location}&amp;session=${job.id}">${dateFormatter.format(job.created_at)}</a>
      · ${escapeHtml(job.end_reason === 'provider_confirmed' ? 'Cancelada. A ferramenta confirmou que parou.' : agentStateLabels[job.state] ?? 'Indisponível')}</li>`).join('')}</ul>`}
    <p role="status" data-alerts="/api/limit-notices" data-notice-scope="${noticeScope}" data-latest="${alerts.items[0]?.id ?? ''}"></p>
    </section></div><script src="/limits.js" defer></script>
  </main>`);
}

export function profilePage(me: Profile, found?: Pick<Profile, 'name' | 'username' | 'public_code'> | null) {
  return page('Perfil e pessoas', `<main id="main-content" class="access-panel profile" tabindex="-1">
    <header class="feed-title">${brand}<a href="/">Voltar ao workspace</a></header>
    <h1>Perfil e pessoas</h1><p><a href="/settings">Configurações de aparência</a></p>
    <a href="/notices#notifications">Configurações de notificações</a>
    <div class="profile-grid">
      <section aria-labelledby="my-profile">
        <h2 id="my-profile">${avatar(me.name)} @${escapeHtml(me.username)}</h2>
        <form method="post" action="/profile">
          ${identityFields(me)}
          <button>Salvar perfil</button>
        </form>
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
            ${avatar(found.name)}<div><strong>${escapeHtml(found.name)}</strong>
            <div>@${escapeHtml(found.username)}</div><small>Código público · ${escapeHtml(found.public_code)}</small></div>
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

export function settingsPage(selected: Theme, saved: boolean) {
  return page('Configurações', `<main id="main-content" class="access-panel settings" tabindex="-1">
    <header>${brand}<a href="/">Voltar ao workspace</a></header>
    <h1>Configurações</h1>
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
  </main>`);
}

export function integrationsPage(workspace:string, devices:Device[], connections:import('./agent-connections.ts').Connection[], folders:import('./agent-folders.ts').FolderRow[]=[]) {
  const scope = `?workspace=${workspace}`;
  const paired = devices.filter(d => !d.revoked_at);
  const login = { ok:'confirmado', missing:'ausente', unknown:'desconhecido' };
  const capabilities = new Map([['detect','Detecção'],['auth.status','Estado do login'],['models.list','Modelos'],
    ['chat.text','Texto'],['cancel','Cancelar transporte'],['session.resume','Retomar conversa'],['cancel.confirm','Parada confirmada']]);
  return page('Integrações de IA', `<main class="access-panel integrations" id="main-content" tabindex="-1">
    <header>${brand}<a href="/agent${scope}">Conversas de IA</a></header>
    <h1>Integrações de IA</h1>
    <p>Inicie o Bridge no computador pareado. Conecte a IA aqui e aprove cada mensagem no terminal.</p>
    <p><a href="/devices${scope}">Parear computador</a> · <a href="/integrations${scope}">Atualizar estado</a> · <a href="/agent/approvals/history${scope}">Histórico de aprovações</a></p>
    <p><button type="button" class="secondary" data-pick-folder hidden>Escolher pasta neste computador</button>
      <span role="status" data-folder-status></span></p>
    ${paired.map(device => `<section>
      <header><h2>${escapeHtml(device.name)}</h2>
        <form method="post" action="/remote/start${scope}">
          <input type="hidden" name="id" value="${device.id}"><button class="secondary">Diagnosticar</button>
        </form></header>
      ${connections.filter(c => c.device_id === device.id).map(c => {
        const status = c.revoked_at ? 'Revogada' : !c.online ? 'Offline' : !c.enabled ? 'Desconectada' :
          c.ready ? 'Disponível' : 'Texto indisponível';
        const room = encodeURIComponent([device.id,c.model,c.id].join('|'));
        return `<article class="ai-chat">
          <strong>${escapeHtml(c.adapter_id)} · ${escapeHtml(c.model)}</strong>
          <p>${status} · ${escapeHtml(c.instance_label)} · v${escapeHtml(c.version)} · Login ${login[c.auth_state]}</p>
          <small>${c.capabilities.map(key => capabilities.get(key)).filter(Boolean).join(' · ')}</small>
          ${c.auth_state !== 'ok' && c.adapter_id !== 'ollama' ? '<p>Faça login localmente no aplicativo oficial e reinicie o Bridge.</p>' : ''}
          ${c.revoked_at ? '' : `<form method="post" action="/integrations${scope}">
            <input type="hidden" name="id" value="${c.id}">
            ${c.ready ? `<a href="/agent${scope}&amp;room=${room}">Abrir conversa</a>` : ''}
            ${c.enabled ? '<button class="secondary" name="action" value="disconnect">Desconectar</button>'
              : `<button name="action" value="connect" ${!c.online || !c.capabilities.includes('chat.text') ? 'disabled' : ''}>Conectar</button>`}
          </form>
          <details><summary>Revogar acesso</summary>
            <p>Encerra a sessão desta instância e impede sua reconexão. A parada no provedor pode não ser confirmada.</p>
            <form method="post" action="/integrations${scope}">
              <input type="hidden" name="id" value="${c.id}">
              <label><input type="checkbox" name="confirm" value="yes" required>Confirmo a revogação</label>
              <button name="action" value="revoke">Revogar</button>
            </form>
          </details>`}
        </article>`;
      }).join('') || '<p>Nenhum anúncio recebido. Execute o comando gateway no Bridge e atualize o estado.</p>'}
      <section class="ai-chat" aria-label="Pastas autorizadas de ${escapeHtml(device.name)}">
        <h3>Pastas autorizadas</h3>
        <p>O servidor guarda só o rótulo. O caminho fica no computador.</p>
        ${folders.filter(folder => folder.device_id === device.id).map(folder => `<div>
          <strong>${escapeHtml(folder.label)}</strong> · ${folder.revoked_at ? 'Revogada' : 'Ativa'}
          ${folder.revoked_at ? '' : `<form method="post" action="/integrations${scope}">
            <input type="hidden" name="id" value="${folder.id}"><input type="hidden" name="action" value="revoke-folder">
            <label><input type="checkbox" name="confirm" value="yes" required>Confirmo a revogação de ${escapeHtml(folder.label)}</label>
            <button class="secondary">Revogar pasta</button>
          </form>`}
        </div>`).join('') || '<p>Nenhuma pasta autorizada.</p>'}
      </section>
    </section>`).join('') || '<p>Nenhum computador pareado neste workspace.</p>'}
    <script src="/folders.js" defer></script>
  </main>`);
}

const decisionText = (item:import('./remote-guard.ts').ApprovalHistory) =>
  item.decision==='allow' ? 'Permitido' : item.decision==='deny' ? 'Negado' : item.decision==='invalidated' ? 'Invalidado'
  : item.expired ? 'Prazo vencido' : 'Aguardando';
const stamp = (date:Date|null) => date ? `<time datetime="${date.toISOString()}">${date.toISOString().slice(0,16).replace('T',' ')} UTC</time>` : '—';

export function approvalHistoryPage(workspace:string, history:{items:import('./remote-guard.ts').ApprovalHistory[];more:boolean}, number:number) {
  const scope = `?workspace=${workspace}`;
  const link = (target:number) => `/agent/approvals/history${scope}&amp;page=${target}`;
  return page('Histórico de aprovações', `<main class="access-panel integrations" id="main-content" tabindex="-1">
    <header>${brand}<a href="/integrations${scope}">Integrações de IA</a></header>
    <h1>Histórico de aprovações</h1>
    <p>Mostra só o tipo, a pasta pelo rótulo, a decisão e quem decidiu. Caminhos, comandos e textos da ferramenta não são guardados.</p>
    ${history.items.length ? `<table><caption>Aprovações mais recentes primeiro</caption>
      <thead><tr><th scope="col">Pedido</th><th scope="col">Conexão</th><th scope="col">Tipo</th><th scope="col">Pasta</th>
        <th scope="col">Decisão</th><th scope="col">Quem decidiu</th><th scope="col">Decidido</th></tr></thead>
      <tbody>${history.items.map(item => `<tr>
        <td>${stamp(item.created_at)}</td>
        <td>${escapeHtml(item.computer)} · ${escapeHtml(item.adapter)}${item.instance ? ' · ' + escapeHtml(item.instance) : ''}<br><small>Tentativa ${escapeHtml(item.attempt.slice(0,8))}</small></td>
        <td>${escapeHtml(item.summary)}</td><td>${item.folder ? escapeHtml(item.folder) : '—'}</td>
        <td>${decisionText(item)}</td>
        <td>${item.phone ? 'Celular ' + escapeHtml(item.phone) : item.by_desktop ? 'Desktop' : '—'}</td>
        <td>${stamp(item.decided_at)}</td></tr>`).join('')}</tbody></table>`
      : '<p>Nenhuma aprovação registrada.</p>'}
    <nav aria-label="Páginas">${number>0 ? `<a href="${link(number-1)}">Mais recentes</a>` : ''}
      ${history.more ? `<a href="${link(number+1)}">Mais antigas</a>` : ''}</nav>
  </main>`);
}

export function mobilePage(location:string, origin:string,
  links:Awaited<ReturnType<typeof import('./device-link.ts').linkedDevices>>, issued?:{code:string;expires:number},
  connections:import('./agent-connections.ts').Connection[]=[], session?:{id:string;chat:string|null;sent?:string}, selectedChat:string|null=null, folders:{id:string;device_id:string;label:string}[]=[]) {
  const scope = location.slice('/mobile'.length);
  const available = connections.filter(c=>c.enabled && !c.revoked_at && links.some(l=>l.active && l.desktop_device_id===c.device_id));
  const activeChat = session?.chat ?? selectedChat ?? available[0]?.chat_id;
  const qr = qrcode(0,'M');
  if (issued) {
    qr.addData(origin+location+'#'+issued.code);
    qr.make();
  }
  return page('Meus computadores',`<main id="main-content" class="access-panel mobile" tabindex="-1">
    <header>${brand}<a href="/">Workspace</a></header><h1>Meus computadores</h1><a href="/notices">Avisos das IAs</a>
    ${issued ? `<section data-code-expiry="${issued.expires}" class="ai-chat">
      <h2>Vincular celular</h2><p>No celular, entre na mesma conta e workspace antes de ler o QR ou digitar o código.</p>
      ${qr.createSvgTag(4,16)}<p><code>${issued.code}</code></p><time></time>
      <p>Após o envio, execute <code>talkbyte-bridge review-link</code> neste computador. Compare o identificador antes de permitir.</p>
    </section>` : `<details id="redeem"><summary>Vincular com código</summary>
      <form method="post" action="/mobile/redeem${scope}">
        <label>Código do computador<input name="code" autocomplete="off" maxlength="32" required></label>
        <label>Apelido do celular<input name="label" required maxlength="40" placeholder="Celular"></label>
        <button>Solicitar vínculo</button>
      </form></details>`}
    ${approvalPanel(scope, session?.chat ?? available.find(c=>c.chat_id===activeChat)?.chat_id, session?.id)}
    <p><a href="${location}">Atualizar vínculos</a></p>
    ${available.length ? `<nav class="agent-list" aria-label="IAs">${available.map(c=>`
      <a href="${location}&amp;chat=${c.chat_id}" ${activeChat===c.chat_id?'aria-current="page"':''}>
        ${escapeHtml(c.adapter_id+' · '+c.instance_label+' · '+c.model)} · ${escapeHtml(links.find(l=>l.desktop_device_id===c.device_id)!.name)}
        <small>${c.busy?'Ocupado':c.ready?'Online':'Offline'}</small></a>`).join('')}</nav>` : ''}
    ${historyPanel(scope,available.find(c=>c.chat_id===activeChat)?.chat_id)}
    ${session?.sent ? `<p data-sent><strong>Você</strong> ${escapeHtml(session.sent)}</p>` : ''}
    ${session ? `<section data-agent-events="/agent/events${scope}&amp;session=${session.id}&amp;resume=1${session.chat ? '&amp;chat='+session.chat : ''}" class="ai-chat">
      <h2>Resposta</h2><p role="status"></p><pre class="agent-output"></pre>
      <form action="/mobile/cancel${scope}" method="post">
        <input type="hidden" name="id" value="${session.id}">${session.chat ? `<input type="hidden" name="chat" value="${session.chat}">` : ''}<button>Parar</button>
      </form></section><script src="/agent.js" defer></script>` : ''}
    ${links.map(l => `<article class="ai-chat">
      <h2>${escapeHtml(l.name)} · ${escapeHtml(l.label)}</h2>
      <p>${l.active ? 'Vínculo ativo' : 'Aguardando confirmação no computador'} · ${l.id.slice(0,8)}</p>
      ${l.active ? available.filter(c=>c.ready && c.chat_id===activeChat && c.device_id===l.desktop_device_id).map(c=>`
        <form method="post" action="/mobile/start${scope}">
          <input type="hidden" name="id" value="${l.id}">
          <input type="hidden" name="connection" value="${c.id}"><input type="hidden" name="chat" value="${c.chat_id}">
          ${c.capabilities.includes('approval.relay') && folders.some(f=>f.device_id===c.device_id) ? `<label>Pasta autorizada<select name="folder">
            <option value="">Sem pasta (só texto)</option>
            ${folders.filter(f=>f.device_id===c.device_id).map(f=>`<option value="${f.id}">${escapeHtml(f.label)}</option>`).join('')}
          </select></label>` : ''}
          <label>${escapeHtml(c.adapter_id)} · ${escapeHtml(c.model)}
            <textarea autocomplete="off" name="prompt" required maxlength="4096" rows="3"></textarea>
          </label><button>Solicitar aprovação local</button>
        </form>`).join('') || '<p>Sem IA disponível neste aparelho. Confira o Bridge.</p>' : ''}
      <form method="post" action="/mobile/revoke${scope}" data-confirm="Revogar este vínculo?">
        <input type="hidden" name="id" value="${l.id}"><button class="secondary">Revogar vínculo</button>
      </form></article>`).join('') || '<p>Nenhum vínculo ativo.</p>'}
    <script src="/mobile.js" defer></script></main>`);
}
