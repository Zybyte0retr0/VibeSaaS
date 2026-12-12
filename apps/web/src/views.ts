import type { FeedFilter, listFeed } from './feed.ts';
import type { RemoteSession, RemoteState } from './remote-sessions.ts';
import type { BridgeRequest } from './bridge-requests.ts';
import type { Device } from './bridge.ts';
import type { DirectContact } from './direct.ts';
import type { ChannelThread } from './threads.ts';
import { permits, type Access, type Role, type Viewer } from './auth.ts';
import type { Invite, Member } from './collaboration.ts';

export type Channel = { id: string; name: string };
export type Message = { id: string; author: string; body: string; created_at: Date };

const entities: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
};
export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => entities[character]);

const brand = '<a class="brand" href="/"><span>&gt;_</span>TalkByte</a>';

function page(title: string, content: string) {
  return `<!doctype html>
  <html lang="pt-BR">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="theme-color" content="#090b0a">
    <title>${escapeHtml(title)} · TalkByte</title>
    <link rel="manifest" href="/manifest.webmanifest">
    <link rel="icon" href="/pwa/icon-192.png" type="image/png">
    <link rel="apple-touch-icon" href="/pwa/icon-180.png">
    <link rel="stylesheet" href="/style.css">
  </head>
  <body>
    <a class="skip-link" href="#main-content">Pular para o conteúdo</a>
    <p class="network-status" data-connection-status role="status"></p>
    ${content}
    <script src="/pwa-client.js" defer></script>
  </body>
  </html>`;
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
        ${register ? '<label>Nome de exibição (apelido)<input name="name" autocomplete="nickname" required maxlength="60"></label><label>Usuário (opcional)<input name="username" maxlength="30" placeholder="Gerado se vazio"></label><label><input type="checkbox" name="visible"> Permitir busca pelo meu usuário ou código</label><small>Código público de 11 caracteres disponível no perfil.</small>' : ''}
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

export function workspacePage(viewer: Viewer, access: Access, channels: Channel[], active: Channel, messages: Message[], error = '') {
  const selection = access.workspace_id === viewer.access[0].workspace_id ? '' : `workspace=${access.workspace_id}`;
  const actionQuery = selection ? `?${selection}` : '';
  const channelQuery = selection ? `&${selection}` : '';
  const threadBase = `/threads?workspace=${access.workspace_id}&amp;channel=${active.id}`;
  return page(active.name, `<div class="workspace">
    <aside>
      ${brand}
      <a class="mobile-jump" href="#main-content">Ir para a conversa</a>
      <div class="workspace-label">${escapeHtml(access.workspace_name)}</div>
      <a href="/feed">Feed</a>
      <nav aria-label="Workspaces">
        ${viewer.access.map(item => `<a href="/?workspace=${item.workspace_id}" ${item.workspace_id === access.workspace_id ? 'aria-current="page"' : ''}>${escapeHtml(item.workspace_name)}</a>`).join('')}
      </nav>
      ${permits(access.role, 'manage') ? `<a href="/access?workspace=${access.workspace_id}">Gerenciar acesso</a><a href="/devices?workspace=${access.workspace_id}">Dispositivos</a><a href="/remote?workspace=${access.workspace_id}">Remote Control</a>` : ''}
      <details><summary>Aceitar convite</summary>
        <form method="post" action="/invites/accept">
          <label>Código<input name="code" required maxlength="43" autocomplete="off"></label>
          <button>Participar</button>
        </form>
      </details>
      ${permits(access.role, 'write') ? `<a href="/direct?workspace=${access.workspace_id}">Mensagens diretas</a>` : ''}
      <nav aria-label="Canais">
        <h2>Canais</h2>
        ${channels.map(channel => `<a href="/?channel=${channel.id}${channelQuery}" ${channel.id === active.id ? 'aria-current="page"' : ''}><span>#</span> ${escapeHtml(channel.name)}</a>`).join('')}
      </nav>
      ${permits(access.role, 'channels') ? `<form class="channel-form" method="post" action="/channels${actionQuery}">
        <label>Novo canal<input name="name" required maxlength="40" placeholder="ex. produto"></label>
        <button aria-label="Criar canal">+</button>
      </form>` : ''}
      <a href="/profile">Perfil e pessoas</a><footer><span>${escapeHtml(viewer.name)}</span><form method="post" action="/logout"><button>Sair</button></form></footer>
    </aside>
    <main id="main-content" tabindex="-1" class="conversation">
      <header><h1><span>#</span> ${escapeHtml(active.name)}</h1></header>
      ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
      <div class="live-status" role="status"></div>
      <section class="history" aria-label="Últimas mensagens" aria-live="polite"
        data-events="/events?channel=${active.id}${channelQuery}&amp;after=${messages.at(-1)?.id ?? '0'}"
        data-thread-base="${threadBase}">
        ${messages.length ? messages.map(message => messageArticle(message, `${threadBase}&amp;message=${message.id}`)).join('') : '<div class="empty"><span aria-hidden="true">#</span><h2>Comece a conversa</h2><p>Envie a primeira mensagem neste canal.</p></div>'}
      </section>
      ${permits(access.role, 'write') ? `<form class="composer" id="composer" method="post" action="/messages${actionQuery}">
        <input type="hidden" name="channel" value="${active.id}">
        <label>Mensagem<textarea name="body" required maxlength="2000" rows="2" placeholder="Escreva uma mensagem"></textarea></label>
        <button>Enviar</button>
      </form>` : '<p class="read-only">Seu papel permite ler mensagens.</p>'}
    </main>
    <script src="/live.js" defer></script>
  </div>`);
}

function messageArticle(message: Message, threadLink?: string) {
  const initial = Array.from(message.author)[0]?.toUpperCase() ?? '';
  return `<article>
    <div class="avatar" aria-hidden="true">${escapeHtml(initial)}</div>
    <div class="message"><strong>${escapeHtml(message.author)}</strong>
      <time datetime="${message.created_at.toISOString()}">${dateFormatter.format(message.created_at)}</time>
      <p>${escapeHtml(message.body)}</p>
      ${threadLink ? `<a href="${threadLink}">Abrir thread</a>` : ''}
    </div>
  </article>`;
}

export function threadPage(access: Access, thread: ChannelThread, archive: boolean) {
  const scope = `?workspace=${access.workspace_id}&amp;channel=${thread.channel.id}&amp;message=${thread.parent.id}`;
  const live = archive ? '' : `aria-live="polite" data-events="/threads/events${scope}&amp;after=${thread.replies.at(-1)?.id ?? '0'}"`;
  return page(`Thread em #${thread.channel.name}`, `<div class="workspace">
    <aside>
      ${brand}
      <a href="/?workspace=${access.workspace_id}&amp;channel=${thread.channel.id}">Voltar ao canal</a>
    </aside>
    <main id="main-content" tabindex="-1" class="conversation">
      <header><h1>Thread em #${escapeHtml(thread.channel.name)}</h1></header>
      ${archive ? `<p><a href="/threads${scope}">Voltar às respostas recentes</a></p>` : '<div class="live-status" role="status"></div>'}
      <section class="history" aria-label="Mensagem original e respostas" ${live}>
        <h2>Mensagem original</h2>
        ${messageArticle(thread.parent)}
        <h2>Respostas <span data-reply-count="${thread.total}">(${numberFormatter.format(BigInt(thread.total))})</span></h2>
        ${thread.older ? `<p><a href="/threads${scope}&amp;before=${thread.older}">Respostas anteriores</a></p>` : ''}
        ${thread.replies.length ? thread.replies.map(message => messageArticle(message)).join('') :
          '<p class="empty">Nenhuma resposta nesta página.</p>'}
      </section>
      ${archive ? '' : `${permits(access.role, 'write') ? `<form class="composer" id="composer" method="post" action="/threads/reply${scope}">
        <label>Resposta<textarea name="body" required maxlength="2000" rows="2"></textarea></label>
        <button>Responder</button>
      </form>` : '<p class="read-only">Seu papel permite ler respostas.</p>'}
      <script src="/live.js" defer></script>`}
    </main>
  </div>`);
}

type DirectThread = { id: string; peer: string; messages: Message[]; older?: string; archive: boolean };

export function directPage(
  access: Access, contacts: DirectContact[], conversations: DirectContact[], filter: string, thread?: DirectThread
) {
  const query = `?workspace=${access.workspace_id}`;
  const inbox = `/direct${query}`;
  const selected = thread ? `${inbox}&amp;conversation=${thread.id}` : inbox;
  return page('Mensagens diretas', `<div class="workspace">
    <aside>
      ${brand}
      <a class="mobile-jump" href="#main-content">Ir para a conversa</a>
      <a href="/${query}">Voltar ao workspace</a>
      <nav aria-label="Conversas diretas">
        <h2>Conversas</h2>
        ${conversations.map(item => `<a href="${inbox}&amp;conversation=${item.id}" ${thread?.id === item.id ? 'aria-current="page"' : ''}>${escapeHtml(item.name)}</a>`).join('')}
      </nav>
      <form action="/direct" method="get">
        <input name="workspace" type="hidden" value="${access.workspace_id}">
        <label>Buscar membro<input name="q" maxlength="80" value="${escapeHtml(filter)}"></label>
        <button>Buscar</button>
      </form>
      ${contacts.length ? `<form action="/direct/start${query}" method="post">
        <label>Membro<select name="peer" required>${contacts.map(contact =>
          `<option value="${contact.id}">${escapeHtml(contact.name)}</option>`).join('')}</select></label>
        <button>Abrir conversa</button>
      </form>` : '<p>Nenhum membro disponível.</p>'}
    </aside>
    <main id="main-content" tabindex="-1" class="conversation">
      <header><h1>${thread ? escapeHtml(thread.peer) : 'Mensagens diretas'}</h1></header>
      ${thread ? `
        ${thread.archive ? `<p><a href="${selected}">Voltar às mensagens recentes</a></p>` : '<div class="live-status" role="status"></div>'}
        <section class="history" aria-label="Histórico de mensagens" ${thread.archive ? '' :
          `aria-live="polite" data-events="/direct/events${query}&amp;conversation=${thread.id}&amp;after=${thread.messages.at(-1)?.id ?? '0'}"`}>
          ${thread.older ? `<a href="${selected}&amp;before=${thread.older}">Mensagens anteriores</a>` : ''}
          ${thread.messages.length ? thread.messages.map(message => messageArticle(message)).join('') :
            '<p class="empty">Nenhuma mensagem nesta página.</p>'}
        </section>
        ${thread.archive ? '' : `<form class="composer" id="composer" method="post" action="/direct/send${query}">
          <input name="conversation" type="hidden" value="${thread.id}">
          <label>Mensagem<textarea name="body" required maxlength="2000" rows="2"></textarea></label>
          <button>Enviar</button>
        </form><script src="/live.js" defer></script>`}
      ` : '<section class="history"><p>Escolha uma conversa ou abra uma com outro membro do workspace.</p></section>'}
    </main>
  </div>`);
}

const roleLabels: Record<Role, string> = {
  owner: 'Proprietário', administrator: 'Administrador', member: 'Membro', guest: 'Convidado'
};
const stateLabels: Record<Invite['state'], string> = {
  active: 'Ativo', expired: 'Expirado', revoked: 'Revogado', used: 'Usado'
};

export function accessPage(access: Access, data: { invites: Invite[]; members: Member[] }, code?: string) {
  const query = `?workspace=${access.workspace_id}`;
  return page('Gerenciar acesso', `<main id="main-content" tabindex="-1" class="access-panel">
    ${brand}
    <p><a href="/${query}">Voltar ao workspace</a></p>
    <h1>Gerenciar acesso</h1>
    <p>${escapeHtml(access.workspace_name)}</p>
    <form action="/access/invites${query}" method="post">
      <label>Papel<select name="role">
        <option value="member">Membro</option><option value="guest">Convidado</option>
        <option value="administrator">Administrador</option>
      </select></label>
      <button>Criar convite</button>
    </form>
    ${code ? `<p>Compartilhe este código de uso único. Ele expira em 24 horas.</p>
      <label>Código do convite<input name="invite-code" readonly value="${code}"></label>` : ''}
    <h2>Convites</h2>
    <ul>${data.invites.map(invite => `<li>${roleLabels[invite.role]} · ${stateLabels[invite.state]} · ${dateFormatter.format(invite.expires_at)}
      ${invite.state === 'active' ? revoke('invite', invite.id, query) : ''}</li>`).join('')}</ul>
    <h2>Membros</h2>
    <ul>${data.members.map(member => `<li>${escapeHtml(member.name)} · ${roleLabels[member.role]}
      ${revoke('member', member.id, query)}</li>`).join('')}</ul>
  </main>`);
}

function revoke(kind: 'invite' | 'member', id: string, query: string) {
  return `<form action="/access/revoke-${kind}${query}" method="post">
    <input type="hidden" name="id" value="${id}">
    <button>${kind === 'invite' ? 'Revogar convite' : 'Revogar acesso'}</button>
  </form>`;
}

export function devicesPage(access: Access, devices: Device[], requests: BridgeRequest[], code?: string) {
  const query = `?workspace=${access.workspace_id}`;
  return page('Dispositivos', `<main id="main-content" tabindex="-1" class="access-panel">
    ${brand}
    <p><a href="/${query}">Voltar ao workspace</a></p>
    <h1>Dispositivos</h1>
    <form action="/devices/pair${query}" method="post"><button>Gerar código de pareamento</button></form>
    ${code ? `<p>Digite este código no TalkByte Bridge. Uso único, válido por 10 minutos.</p>
      <label>Código de pareamento<input name="pairing-code" readonly value="${code}"></label>` : ''}
    <ul>${devices.map(device => `<li>${escapeHtml(device.name)} ·
      ${device.revoked_at ? 'Revogado' : `Último contato ${dateFormatter.format(device.last_seen_at)}`}
      ${device.revoked_at ? '' : `<form action="/devices/status${query}" method="post">
        <input type="hidden" name="id" value="${device.id}"><button>Solicitar confirmação</button>
      </form><form action="/devices/revoke${query}" method="post">
        <input type="hidden" name="id" value="${device.id}"><button>Revogar dispositivo</button>
      </form>`}</li>`).join('')}</ul>
    <h2>Solicitações de confirmação</h2>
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

export function remotePage(access: Access, devices: Device[], sessions: RemoteSession[], selected: string | null) {
  const scope = `?workspace=${access.workspace_id}`;
  const active = sessions.find(session => session.id === selected);
  return page('Remote Control', `<main id="main-content" tabindex="-1" class="access-panel">
    ${brand}
    <p><a href="/${scope}">Voltar ao workspace</a></p>
    <h1>Remote Control</h1>
    <p><a href="/agent${scope}">Conversas de IA e limites</a></p>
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
    ${active ? `<section data-remote-events="/remote/events${scope}&amp;session=${active.id}">
      <h2>Eventos da sessão</h2><p id="remote-connection" role="status"></p><ol aria-live="polite"></ol>
    </section><script src="/remote.js" defer></script>` : ''}
  </main>`);
}

export function feedPage(data: Awaited<ReturnType<typeof listFeed>>, filter: FeedFilter, status = '') {
  const { entries, sources, history, more } = data;
  const pageUrl = (page: number) => '/feed?' + new URLSearchParams({
    q: filter.query, category: filter.category, favorites: filter.favorite ? '1' : '0', page: String(page)
  });
  return page('Feed', `<main id="main-content" tabindex="-1" class="access-panel">
    ${brand}
    <p><a href="/">Voltar ao workspace</a></p>
    <h1>Feed</h1>
    <h2>Fontes</h2>
    <form action="/feed/sources" method="post">
      <label>Nome<input name="name" maxlength="80" required></label>
      <label>Categoria<input name="category" maxlength="60"></label>
      <button>Cadastrar fonte</button>
    </form>
    ${sources.length ? `<ul>${sources.map(source => `<li>${escapeHtml(source.name)}
      ${source.category ? `· ${escapeHtml(source.category)}` : ''}
      <form action="/feed/remove-source" method="post">
        <input name="id" type="hidden" value="${source.id}"><button>Remover fonte</button>
      </form></li>`).join('')}</ul>` : '<p>Nenhuma fonte cadastrada.</p>'}
    <h2>Importar ou atualizar</h2>
    <form action="/feed" method="post">
      <label>Fonte<select name="source"><option value="">Sem fonte</option>${sources.map(source =>
        `<option value="${source.id}">${escapeHtml(source.name)}</option>`).join('')}</select></label>
      <label>Formato<select name="format"><option value="rss">RSS</option><option value="atom">Atom</option></select></label>
      <label>XML do feed<textarea name="rss" rows="6" maxlength="20000" required></textarea></label>
      <button>Importar publicações</button>
    </form>
    ${status ? `<p role="status">${escapeHtml(status)}</p>` : ''}
    <h2>Publicações</h2>
    <p><a href="/feed/favorites.json">Exportar favoritos em JSON</a></p>
    <form action="/feed" method="get">
      <label>Categoria<select name="category"><option value="">Todas</option>${[...new Set(sources.map(item => item.category).filter(Boolean))].map(category =>
        `<option value="${escapeHtml(category)}" ${filter.category === category ? 'selected' : ''}>${escapeHtml(category)}</option>`).join('')}</select></label>
      <label>Buscar<input name="q" maxlength="120" value="${escapeHtml(filter.query)}"></label>
      <label><input name="favorites" type="checkbox" value="1" ${filter.favorite ? 'checked' : ''}>Só favoritos</label>
      <button>Filtrar</button>
    </form>
    ${entries.length ? `<ul>${entries.map(entry =>
      `<li><a rel="noreferrer noopener" href="${escapeHtml(entry.url)}">${escapeHtml(entry.title)}</a>
        ${entry.source_name ? `<small>${escapeHtml(entry.source_name)}</small>` : ''}
        <form action="/feed/favorite" method="post">
          <input name="url" type="hidden" value="${escapeHtml(entry.url)}">
          <button name="favorite" value="${entry.favorite ? '0' : '1'}">${entry.favorite ? 'Remover favorito' : 'Favoritar'}</button>
        </form></li>`
    ).join('')}</ul>` : '<p>Nenhuma publicação encontrada.</p>'}
    ${filter.page > 1 ? `<a href="${escapeHtml(pageUrl(filter.page - 1))}">Página anterior</a>` : ''}
    ${more ? `<a href="${escapeHtml(pageUrl(filter.page + 1))}">Próxima página</a>` : ''}
    <h2>Histórico de importações</h2>
    <ul>${history.map(item => `<li>${escapeHtml(item.source_name ?? 'Sem fonte')} ·
      ${item.added} novas · ${dateFormatter.format(item.imported_at)}</li>`).join('')}</ul>
  </main>`);
}

const agentStateLabels: Record<string, string> = {
  pending: 'Aguardando aprovação', running: 'Em andamento', cancelling: 'Cancelamento solicitado',
  completed: 'Concluída', cancelled: 'Cancelada no Bridge', denied: 'Recusada',
  failed: 'Falhou', revoked: 'Revogada', expired: 'Expirada', interrupted: 'Resultado desconhecido'
};

export function agentPage(location: string, devices: { id: string; name: string; model: string }[],
  history: { id: string; device_id: string; model: string; state: string; created_at: Date }[],
  alerts: import('./agent-notices.ts').Notice[], selected: string | null, session?: string) {
  const scope = location.slice('/agent'.length);
  const rooms = new Map<string, string>();
  for (const job of history) rooms.set(job.device_id + '|' + job.model, job.model + ' · ' + job.device_id.slice(0, 8));
  for (const d of devices) rooms.set(d.id + '|' + d.model, d.model + ' · ' + d.name);
  const active = selected ?? rooms.keys().next().value;
  const online = devices.some(d => d.id + '|' + d.model === active);
  const unread = alerts.filter(a => a.unread);
  const recent = history.filter(job => job.device_id + '|' + job.model === active);
  const limits = active === 'limits';
  return page('Conversas de IA', `<main id="main-content" tabindex="-1" class="access-panel ai-hub">
    ${brand}<p><a href="/remote${scope}">Remote Control</a> / Conversas de IA</p>
    <h1>Suas IAs</h1>
    <div class="ai-grid"><nav aria-label="Conversas de IA">
      <a href="${location}&amp;room=limits" ${limits ? 'aria-current="page"' : ''}>Avisos de limites <b data-unread>${unread.length}</b></a>
      <h2>Chats privados</h2>
      ${Array.from(rooms, ([key, label]) => `<a href="${location}&amp;room=${encodeURIComponent(key)}" ${key === active ? 'aria-current="page"' : ''}>${escapeHtml(label)}</a>`).join('')}
      <a href="/devices${scope}">Gerenciar dispositivos</a>
    </nav><section class="ai-chat">
    ${limits ? `<h2>Avisos de limites</h2>
      <p>O Bridge informa quando uma cota volta. Apenas avisos das suas IAs, por até 24 horas nesta execução.</p>
      <button type="button" data-notify>Ativar notificações nesta aba</button>
      <ul>${alerts.map(a => `<li>${escapeHtml(a.provider)} · ${escapeHtml(a.model)} · limite restabelecido · ${dateFormatter.format(new Date(a.at))}
      ${a.unread ? `<form action="/agent/read${scope}" method="post"><input type="hidden" name="id" value="${a.id}"><button>Marcar como lido</button></form>` : 'Lido'}</li>`).join('') || '<li>Nenhum retorno de limite informado.</li>'}</ul>`
    : `<h2>${escapeHtml(rooms.get(active ?? '') ?? 'Conecte uma IA')}</h2>
    ${online ? `<p>Ollama local · aprovação no computador a cada mensagem</p>
      <form action="/agent/start${scope}" method="post">
      <input type="hidden" name="selection" value="${escapeHtml(active!)}">
      <label>Nova mensagem<textarea name="prompt" maxlength="4096" rows="4" required></textarea></label>
      <button>Solicitar aprovação</button></form>` : '<p>IA offline. Inicie o Bridge com um modelo local autorizado.</p>'}
    ${session ? `<section data-agent-events="/agent/events${scope}&amp;session=${session}">
      <h3>Resposta</h3><p role="status"></p><pre class="agent-output"></pre>
      <form action="/agent/cancel${scope}" method="post">
        <input type="hidden" name="id" value="${session}"><button>Cancelar</button>
      </form></section><script src="/agent.js" defer></script>` : ''}
    <h3>Sessões recentes</h3><p>Solicitações independentes. O texto é temporário.</p>
    <ul>${recent.map(job => `<li><a href="${location}&amp;session=${job.id}">${dateFormatter.format(job.created_at)}</a>
      · ${escapeHtml(agentStateLabels[job.state] ?? 'Indisponível')}</li>`).join('')}</ul>`}
    <p role="status" data-alerts="/agent/limits${scope}" data-latest="${alerts[0]?.id ?? ''}"></p>
    </section></div><script src="/limits.js" defer></script>
  </main>`);
}

export function profilePage(me: import('./identity.ts').Profile,
  found?: Pick<import('./identity.ts').Profile, 'name'|'username'|'public_code'> | null) {
  return page('Perfil e pessoas', `<main id="main-content" class="access-panel" tabindex="-1">${brand}
    <h1>Perfil e pessoas</h1><section class="ai-chat"><h2>@${escapeHtml(me.username)}</h2>
    <label>Código público · 11 caracteres<input readonly value="${me.public_code}"></label>
    <form method="post" action="/profile">
      <label>Usuário<input name="username" value="${escapeHtml(me.username)}" minlength="3" maxlength="30" required></label>
      <small>Comece com uma letra. Use letras de a a z, números, hífen ou sublinhado.</small>
      <label>Apelido nas mensagens<input name="name" value="${escapeHtml(me.name)}" maxlength="60" required></label>
      <label><input name="visible" type="checkbox" ${me.discoverable ? 'checked' : ''}> Permitir que outras contas encontrem meu perfil</label>
      <button>Salvar perfil</button>
    </form></section>
    <h2>Encontrar pessoas</h2>
    <form method="get" action="/profile">
      <label>Buscar por<select name="by"><option value="name">Usuário</option><option value="code">Código</option></select></label>
      <label>Valor exato<input name="q" maxlength="30" required></label><button>Buscar</button></form>
    ${found === undefined ? '' : found ? `<p role="status">${escapeHtml(found.name)} · @${escapeHtml(found.username)} · ${found.public_code}</p>`
      : '<p role="status">Nenhum perfil público encontrado.</p>'}
    </main>`);
}
