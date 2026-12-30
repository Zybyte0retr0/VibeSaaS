import type { Viewer } from './auth.ts';
import { actionSheet, avatar, brand, closeMenu, escapeHtml, icon, jump, menu, olderBox, page, sidebarFooter, toolsDetails, topNav } from './views.ts';
import { authorGroup } from './live.ts';
import { beforeFor } from './older.ts';
import { dayKey, daySeparator, withDays } from './days.ts';
import { reactionCodes, type Reaction } from './reaction-codes.ts';
import {
  reportReasons, type CatalogFilter, type Community, type CommunityMessage, type CommunityReply, type CommunityRole, type Membership,
  type CommunityPin, type moderationQueue, type Room, type ThreadRoot
} from './communities.ts';

const roleLabels: Record<CommunityRole, string> = { owner: 'Dono', moderator: 'Moderador', member: 'Membro' };
const visibilityLabels = { public: 'Pública · entrada direta', approval: 'Com aprovação' } as const;
const dateFormatter = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });
const e = escapeHtml;

// Telas de coluna central: marca, barra principal (Comunidades marcada) e "Mais ferramentas" sem dados de workspace.
function header() {
  return `<header class="feed-title">${brand}${topNav(undefined, 'communities')}</header>
    ${toolsDetails(`<nav aria-label="Mais ferramentas">
      <a href="/community-blocks">${icon('close')}Bloqueados</a>
      <a href="/feed">${icon('rss')}Fontes (RSS)</a>
      <a href="/">${icon('chat')}Workspace</a>
    </nav>`)}`;
}

function status(text?: string, error = false) {
  return text ? `<p class="${error ? 'error' : 'notice'}" role="${error ? 'alert' : 'status'}">${e(text)}</p>` : '';
}

export function catalogPage(filter: CatalogFilter, result: { items: (Community & { state: string | null })[]; previous?: string; next?: string },
  message = '', error = false) {
  const { q, topic, language, locale } = filter;
  const query = (cursor: string) => '/communities?' + new URLSearchParams({ q, topic, language, locale }) + (cursor ? '&' + cursor : '');
  return page('Comunidades', `<main id="main-content" class="access-panel communities" tabindex="-1">
    ${header()}
    <h1>Comunidades</h1>
    <p>Comunidades são separadas dos workspaces: participar de uma não dá acesso a dados de nenhum workspace.</p>
    ${status(message, error)}
    <form method="get" action="/communities" class="community-filter" role="search">
      <label>Buscar<input type="search" name="q" maxlength="80" value="${e(filter.q)}"></label>
      <label>Tema<input name="topic" maxlength="40" value="${e(filter.topic)}"></label>
      <label>Linguagem<input name="language" maxlength="40" value="${e(filter.language)}"></label>
      <label>Idioma<input name="locale" maxlength="40" value="${e(filter.locale)}"></label>
      <button>Filtrar</button>
    </form>
    ${result.items.length ? `<ul class="community-list">${result.items.map(item => `<li>
      <div><a href="/communities/${item.id}"><strong>${e(item.name)}</strong></a>
        <small>${e(item.topic)} · ${e(item.language)} · ${e(item.locale)} · ${visibilityLabels[item.visibility]} · ${item.members} ${item.members === 1 ? 'membro' : 'membros'}</small>
        ${item.description ? `<p>${e(item.description)}</p>` : ''}
        ${item.state === 'pending' ? '<small>Pedido de entrada pendente</small>' : item.state === 'active' ? '<small>Você participa</small>' : ''}
      </div></li>`).join('')}</ul>` : '<p class="empty-state">Nenhuma comunidade encontrada.</p>'}
    <nav aria-label="Páginas" class="pager">
      ${result.previous !== undefined ? `<a href="${e(query(result.previous))}">Anterior</a>` : ''}
      ${result.next ? `<a href="${e(query(result.next))}">Próxima</a>` : ''}
    </nav>
    <section aria-labelledby="new-community">
      <h2 id="new-community">Criar comunidade</h2>
      <p id="community-help">Exemplo: <strong>Dev com SI</strong>, tema <em>SI e AGI</em>, linguagem <em>geral</em>, idioma <em>português</em>. SI significa superinteligência.</p>
      <form method="post" action="/communities" class="community-create" aria-describedby="community-help">
        <label>Nome<input name="name" required minlength="2" maxlength="60"></label>
        <label>Endereço (opcional)<input name="slug" maxlength="48" pattern="[a-z0-9\\-]*" placeholder="dev-com-si"></label>
        <label>Tema<input name="topic" required maxlength="40" list="topics"></label>
        <label>Linguagem<input name="language" required maxlength="40" list="languages"></label>
        <label>Idioma<input name="locale" required maxlength="40" list="locales"></label>
        <label class="wide">Descrição<textarea name="description" maxlength="500" rows="2"></textarea></label>
        <fieldset><legend>Visibilidade</legend>
          <label><input type="radio" name="visibility" value="public" checked> Pública · entrada direta</label>
          <label><input type="radio" name="visibility" value="approval"> Com aprovação de moderadores</label>
        </fieldset>
        <datalist id="topics"><option value="SI e AGI"><option value="Programação"><option value="Ciência de dados"></datalist>
        <datalist id="languages"><option value="geral"><option value="TypeScript"><option value="Python"><option value="Rust"></datalist>
        <datalist id="locales"><option value="português"><option value="inglês"><option value="espanhol"></datalist>
        <button>Criar comunidade</button>
      </form>
    </section>
  </main>`);
}

export function joinPage(community: Community, membership: Membership, message = '', error = false) {
  const action = (path: string, label: string, confirm = '') =>
    `<form method="post" action="/communities/${community.id}/${path}"${confirm ? ` data-confirm="${e(confirm)}"` : ''}><button>${label}</button></form>`;
  let control: string;
  switch (membership.state) {
    case 'pending': control = '<p role="status">Seu pedido aguarda a moderação.</p>' + action('leave', 'Cancelar pedido'); break;
    case 'expelled': control = '<p role="status">Você foi expulso desta comunidade. Só o dono pode reverter.</p>'; break;
    default: control = community.visibility === 'public' ? action('join', 'Entrar na comunidade') : action('join', 'Pedir entrada');
  }
  return page(community.name, `<main id="main-content" class="access-panel communities" tabindex="-1">
    ${header()}
    <h1>${e(community.name)}</h1>
    ${status(message, error)}
    <p>${e(community.description)}</p>
    <p><small>${e(community.topic)} · ${e(community.language)} · ${e(community.locale)} · ${visibilityLabels[community.visibility]} · ${community.members} membros</small></p>
    <p>O histórico e os participantes só aparecem para membros.</p>
    ${control}
  </main>`);
}

// Link do fio: sempre um link comum (funciona sem script). Com respostas, fica visível na mensagem com o número,
// atualizado ao vivo pelo community.js; "Responder" mora na barra de ações.
export function replyLabel(total: number) { return total ? `${total} ${total === 1 ? 'resposta' : 'respostas'}` : 'Responder'; }
const threadHref = (base: string, room: string, message: string) => `${base}/rooms/${room}/threads/${message}`;
function threadLink(base: string, room: string, message: string, total: number) {
  return total ? `<a class="thread-link" href="${threadHref(base, room, message)}" data-thread="${message}" data-total="${total}">${replyLabel(total)}</a>` : '';
}

// Reações: a lista fechada de reaction-codes.ts. Formulários nativos (funcionam sem script); o community-reactions.js só evita recarregar.
// Mostra só contagens, nunca quem reagiu. Silenciada(o): contagens somente leitura.
function reactionForm(base: string, kind: 'message' | 'reply', id: string, item: typeof reactionCodes[number], count?: number, mine = false) {
  const label = count === undefined ? item.label : `${item.label}, ${count} ${count === 1 ? 'pessoa' : 'pessoas'}`;
  return `<form class="react-form" method="post" action="${base}/reactions" data-code="${item.code}"><input type="hidden" name="kind" value="${kind}"><input type="hidden" name="id" value="${id}"><input type="hidden" name="code" value="${item.code}">
    <button class="reaction" title="${item.label}" aria-label="${label}"${count === undefined ? '' : ` aria-pressed="${mine}"`}><span aria-hidden="true">${item.glyph}</span>${count === undefined ? '' : `<span class="count">${count}</span>`}</button></form>`;
}
// Na mensagem, só as contagens; o "+" com a lista inteira vai para a barra de ações.
function reactionBar(base: string, kind: 'message' | 'reply', id: string, list: Reaction[] = [], canReact = true) {
  const known = new Map<string, Reaction>(list.filter(item => item.count > 0).map(item => [item.code, item]));
  const shown = reactionCodes.filter(item => known.has(item.code));
  if (!shown.length) return '';
  return `<div class="reactions" role="group" aria-label="Reações">${shown.map(item => canReact
    ? reactionForm(base, kind, id, item, known.get(item.code)!.count, known.get(item.code)!.mine)
    : `<span class="reaction" data-code="${item.code}" role="img" aria-label="${item.label}, ${known.get(item.code)!.count}" title="${item.label}"><span aria-hidden="true">${item.glyph}</span><span class="count">${known.get(item.code)!.count}</span></span>`).join('')}</div>`;
}
function reactionMenu(base: string, kind: 'message' | 'reply', id: string) {
  return `<details class="react-add"><summary aria-label="Adicionar reação" title="Reagir">+</summary><div class="react-menu">${reactionCodes.map(item => reactionForm(base, kind, id, item)).join('')}</div></details>`;
}

// Remover, denunciar (com motivo) e bloquear: as mesmas ações para mensagens e respostas.
function removeForm(action: string, confirm: string) {
  return `<form method="post" action="${action}" data-confirm="${confirm}"><button class="secondary danger msg-action">Remover</button></form>`;
}
function reportActions(base: string, field: 'message' | 'reply', id: string, account: string, author: string) {
  const reasons = Object.entries(reportReasons).map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
  return `<details class="msg-tools"><summary>Denunciar</summary><div class="msg-panel">
          <form method="post" action="${base}/reports"><input type="hidden" name="${field}" value="${id}">
            <label>Motivo<select name="reason">${reasons}</select></label><button class="secondary">Enviar denúncia</button></form></div></details>
        <form method="post" action="/community-blocks" data-confirm="Bloquear ${e(author)}? Você deixará de ver as mensagens dessa pessoa.">
          <input type="hidden" name="account" value="${account}"><input type="hidden" name="action" value="block">
          <input type="hidden" name="back" value="${base}"><button class="secondary msg-action">Bloquear</button></form>`;
}

// Só dono e moderadores fixam (o servidor confere de novo). Formulário nativo, funciona sem script.
function pinForm(base: string, room: string, message: string, pinned: boolean) {
  return `<form class="pin-form" method="post" action="${base}/rooms/${room}/pins"><input type="hidden" name="message" value="${message}"><input type="hidden" name="pin" value="${pinned ? '0' : '1'}"><button class="secondary" aria-pressed="${pinned}">${pinned ? 'Desafixar' : 'Fixar'}</button></form>`;
}

function pinPanel(base: string, room: string, pins: CommunityPin[], shown: CommunityMessage[], role: CommunityRole) {
  const here = new Set(shown.map(item => item.id));
  return `<section class="pins" aria-label="Mensagens fixadas" data-pins${pins.length ? '' : ' hidden'}>
    <h2>Fixadas</h2>
    <ul>${pins.map(pin => `<li data-pin-id="${pin.id}"><strong>${e(pin.author)}</strong>
      <p>${e(pin.body)}</p>
      <span class="pin-actions"><a href="${here.has(pin.id) ? '' : `${base}/rooms/${room}?before=${beforeFor(pin.id)}`}#m-${pin.id}">Ver na conversa</a>
      ${role !== 'member' ? `<form method="post" action="${base}/rooms/${room}/pins"><input type="hidden" name="message" value="${pin.id}"><input type="hidden" name="pin" value="0"><button class="secondary">Desafixar</button></form>` : ''}</span></li>`).join('')}</ul>
  </section>`;
}

function messageArticle(message: CommunityMessage, base: string, viewer: string, role: CommunityRole, room: string, replies: number, pinned: boolean, canReact: boolean) {
  const own = message.author_id === viewer;
  const actions = message.removed ? '' : [
    canReact ? reactionMenu(base, 'message', message.id) : '',
    `<a class="open-thread" href="${threadHref(base, room, message.id)}">Responder</a>`,
    role !== 'member' ? pinForm(base, room, message.id, pinned) : '',
    own || role !== 'member' ? removeForm(`${base}/messages/${message.id}/remove`, 'Remover esta mensagem para todos?') : '',
    own ? '' : reportActions(base, 'message', message.id, message.author_id, message.author)
  ].filter(Boolean).join('\n        ');
  return `<article id="m-${message.id}" data-id="${message.id}"${pinned ? ' data-pinned' : ''} data-group="${authorGroup(message.author_id)}">
    ${avatar(message.author, message.author_id)}
    <div class="message"><strong>${e(message.author)}</strong>
      <time datetime="${message.created_at.toISOString()}">${dateFormatter.format(message.created_at)}</time>
      ${message.removed ? '<p class="removed"><em>Mensagem removida.</em></p>' : `<p>${e(message.body ?? '')}</p>
      ${reactionBar(base, 'message', message.id, message.reactions, canReact)}`}
      ${threadLink(base, room, message.id, replies)}
      ${actionSheet(`actions-community-${message.id}`, message.author, actions)}
    </div>
  </article>`;
}

function sidebar(viewer: Viewer, community: Community, membership: Membership, rooms: Room[], room: Room,
  reports: { reason: keyof typeof reportReasons; state: string; created_at: Date }[]) {
  const role = membership.role!;
  const base = `/communities/${community.id}`;
  return `<aside id="sidebar" aria-label="Navegação da comunidade">
      <div class="side-title">${brand}${closeMenu}</div>
      <div class="options" tabindex="0" role="region" aria-label="Opções da comunidade">
      ${jump}
      <div class="workspace-label">${e(community.name)} · ${roleLabels[role]}</div>
      <nav aria-label="Atalhos">
        <a href="${base}/members">${icon('people')}Membros</a>
        ${role !== 'member' ? `<a href="${base}/moderation">${icon('screen')}Moderação</a>` : ''}
      </nav>
      <nav aria-label="Salas"><h2>Salas</h2><ul class="channels">
        ${rooms.map(item => `<li><a href="${base}/rooms/${item.id}" ${item.id === room.id ? 'aria-current="page"' : ''}>#${e(item.name)}</a></li>`).join('')}
      </ul></nav>
      ${role === 'owner' ? `<form class="channel-form" method="post" action="${base}/rooms">
        <label>Nova sala<input name="name" required maxlength="32" placeholder="ex. agentes"></label><button aria-label="Criar sala">+</button></form>
      <form method="post" action="${base}/visibility" class="channel-form">
        <label>Visibilidade<select name="visibility">
          <option value="public" ${community.visibility === 'public' ? 'selected' : ''}>Pública</option>
          <option value="approval" ${community.visibility === 'approval' ? 'selected' : ''}>Com aprovação</option></select></label>
        <button class="secondary">Salvar</button></form>` : `<form method="post" action="${base}/leave" data-confirm="Sair desta comunidade?"><button class="secondary">Sair da comunidade</button></form>`}
      ${reports.length ? `<details><summary>Minhas denúncias</summary><ul>${reports.map(item =>
        `<li>${reportReasons[item.reason]} · ${item.state === 'open' ? 'em análise' : 'concluída'}</li>`).join('')}</ul></details>` : ''}
      ${toolsDetails(`<nav aria-label="Mais ferramentas">
        <a href="/community-blocks">${icon('close')}Bloqueados</a>
        <a href="/feed">${icon('rss')}Fontes (RSS)</a>
        <a href="/">${icon('chat')}Workspace</a>
      </nav>`)}
      </div>
      ${sidebarFooter(viewer)}
    </aside>`;
}

export function roomPage(viewer: Viewer, community: Community, membership: Membership, rooms: Room[], room: Room,
  messages: CommunityMessage[], counts: Map<string, number>, pins: CommunityPin[], reports: { reason: keyof typeof reportReasons; state: string; created_at: Date }[], message = '', error = false, older?: string, archive = false) {
  const role = membership.role!;
  const base = `/communities/${community.id}`;
  const roomBase = `${base}/rooms/${room.id}`;
  const pinIds = new Set(pins.map(pin => pin.id));
  const muted = membership.muted_until && membership.muted_until > new Date() ? membership.muted_until : null;
  return page(`${community.name} · #${room.name}`, `<div class="community-space">
    ${sidebar(viewer, community, membership, rooms, room, reports)}
    <main id="main-content" tabindex="-1" class="conversation">
      <header>${menu}<h1><span>#</span> ${e(room.name)}</h1>${topNav(undefined, 'communities')}</header>
      ${status(message, error)}
      ${archive ? `<p class="older-back"><a href="${roomBase}">Voltar às mensagens recentes</a></p>` : ''}
      <div class="live-status community-status" role="status" aria-live="polite"></div>
      <div class="presence-line" data-presence hidden><span class="presence-online"></span><span class="presence-typing" role="status" aria-live="polite"></span></div>
      ${pinPanel(base, room.id, pins, messages, role)}
      <section tabindex="0" class="community-history" aria-label="Mensagens da sala"${archive ? '' : ` aria-live="polite"
        data-community-events="${roomBase}/events?after=${messages.at(-1)?.id ?? '0'}" data-typing="${muted ? '' : `${roomBase}/typing`}"`} data-base="${base}" data-viewer="${viewer.id}" data-role="${role}"${muted ? '' : ' data-react="1"'}>
        ${olderBox(older && `${roomBase}?before=${older}`, messages.length > 0)}
        ${messages.length ? withDays(messages, item => messageArticle(item, base, viewer.id, role, room.id, counts.get(item.id) ?? 0, pinIds.has(item.id), !muted))
          : archive ? '<p class="empty">Nenhuma mensagem nesta página.</p>' : '<div class="empty"><span aria-hidden="true">#</span><h2>Comece a conversa</h2><p>Envie a primeira mensagem nesta sala.</p></div>'}
      </section>
      ${archive ? '' : muted ? `<p class="read-only" role="status">Você está silenciado até ${dateFormatter.format(muted)}. A leitura continua liberada.</p>` : `
      <form class="composer" id="composer" method="post" action="${roomBase}/messages">
        <label>Mensagem<textarea name="body" required maxlength="2000" rows="1" placeholder="Mensagem em #${e(room.name)}"></textarea></label>
        <button>${icon('send')}Enviar</button>
      </form>`}
    </main>
  </div>`, ['/community-reactions.js', '/community.js']);
}

function replyArticle(reply: CommunityReply, base: string, viewer: string, role: CommunityRole, open: boolean, canReact: boolean) {
  const own = reply.author_id === viewer;
  const action = `${base}/replies/${reply.id}`;
  const actions = reply.removed ? '' : [
    canReact ? reactionMenu(base, 'reply', reply.id) : '',
    own && open ? `<details class="msg-tools reply-edit"><summary>Editar</summary><div class="msg-panel">
          <form method="post" action="${action}/edit"><label>Resposta<textarea name="body" required maxlength="2000" rows="3">${e(reply.body ?? '')}</textarea></label>
            <button class="secondary">Salvar</button></form></div></details>` : '',
    own || role !== 'member' ? removeForm(`${action}/remove`, 'Remover esta resposta para todos?') : '',
    own ? '' : reportActions(base, 'reply', reply.id, reply.author_id, reply.author)
  ].filter(Boolean).join('\n        ');
  return `<article id="r-${reply.id}" data-id="${reply.id}" data-author-id="${reply.author_id}" data-group="${authorGroup(reply.author_id)}">
    ${avatar(reply.author, reply.author_id)}
    <div class="message"><strong>${e(reply.author)}</strong>
      <time datetime="${reply.created_at.toISOString()}">${dateFormatter.format(reply.created_at)}</time>
      ${reply.removed ? '<p class="removed"><em>Resposta removida.</em></p>' : `<p>${e(reply.body ?? '')}</p>${reply.edited ? '<small class="edited">(editada)</small>' : ''}
      ${reactionBar(base, 'reply', reply.id, reply.reactions, canReact)}`}
      ${actionSheet(`actions-reply-${reply.id}`, reply.author, actions)}
    </div>
  </article>`;
}

export function communityThreadPage(viewer: Viewer, community: Community, membership: Membership, rooms: Room[], room: Room, root: ThreadRoot,
  replies: CommunityReply[], reports: { reason: keyof typeof reportReasons; state: string; created_at: Date }[], message = '', error = false, older?: string, archive = false) {
  const role = membership.role!;
  const base = `/communities/${community.id}`;
  const roomBase = `${base}/rooms/${room.id}`;
  const threadBase = `${roomBase}/threads/${root.id}`;
  const muted = membership.muted_until && membership.muted_until > new Date() ? membership.muted_until : null;
  const open = !root.removed;
  return page(`Fio em #${room.name} · ${community.name}`, `<div class="community-space">
    ${sidebar(viewer, community, membership, rooms, room, reports)}
    <main id="main-content" tabindex="-1" class="conversation">
      <header>${menu}<h1><span>#</span> ${e(room.name)} · fio</h1>${topNav(undefined, 'communities')}</header>
      <p class="thread-back"><a href="${roomBase}">Voltar para #${e(room.name)}</a></p>
      ${status(message, error)}
      <div class="live-status community-status" role="status" aria-live="polite"></div>
      <div class="presence-line" data-presence hidden><span class="presence-online"></span><span class="presence-typing" role="status" aria-live="polite"></span></div>
      <section class="thread-root" aria-label="Mensagem original">
        ${daySeparator(dayKey(root.created_at), new Date(), true)}
        <article data-id="${root.id}">
          ${avatar(root.author, root.author_id)}
          <div class="message"><strong>${e(root.author)}</strong>
            <time datetime="${root.created_at.toISOString()}">${dateFormatter.format(root.created_at)}</time>
            ${root.removed ? '<p class="removed"><em>Mensagem removida. O fio ficou somente para leitura.</em></p>' : `<p>${e(root.body ?? '')}</p>`}
          </div>
        </article>
      </section>
      <h2 class="thread-title">Respostas</h2>
      ${archive ? `<p class="older-back"><a href="${threadBase}">Voltar às respostas recentes</a></p>` : ''}
      <section tabindex="0" class="community-history community-replies" aria-label="Respostas do fio"${archive ? '' : ` aria-live="polite"
        data-thread-events="${threadBase}/events?after=${replies.at(-1)?.id ?? '0'}" data-typing="${muted || !open ? '' : `${threadBase}/typing`}"`}
        data-base="${base}" data-viewer="${viewer.id}" data-role="${role}" data-open="${open ? '1' : ''}"${!muted && open ? ' data-react="1"' : ''}>
        ${olderBox(older && `${threadBase}?before=${older}`, replies.length > 0)}
        ${replies.length ? withDays(replies, item => replyArticle(item, base, viewer.id, role, !muted && open, !muted && open))
          : archive ? '<p class="empty">Nenhuma resposta nesta página.</p>' : '<div class="empty"><span aria-hidden="true">#</span><h2>Sem respostas ainda</h2><p>Responda para abrir a conversa deste fio.</p></div>'}
      </section>
      ${archive ? '' : !open ? '<p class="read-only" role="status">A mensagem original foi removida. Não é possível responder.</p>'
        : muted ? `<p class="read-only" role="status">Você está silenciado até ${dateFormatter.format(muted)}. A leitura continua liberada.</p>` : `
      <form class="composer" id="composer" method="post" action="${threadBase}/replies">
        <label>Resposta<textarea name="body" required maxlength="2000" rows="1" placeholder="Responder no fio"></textarea></label>
        <button>${icon('send')}Responder</button>
      </form>`}
    </main>
  </div>`, ['/community-reactions.js', '/community-thread.js']);
}

export function membersPage(community: Community, members: { account_id: string; name: string; role: CommunityRole }[], viewer: string) {
  const base = `/communities/${community.id}`;
  const reasons = Object.entries(reportReasons).map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
  return page(`Membros · ${community.name}`, `<main id="main-content" class="access-panel communities" tabindex="-1">
    ${header()}
    <h1>Membros de ${e(community.name)}</h1>
    <p><a href="${base}">Voltar às salas</a></p>
    <ul>${members.map(member => `<li><div>${avatar(member.name, member.account_id)} <strong>${e(member.name)}</strong> <small>${roleLabels[member.role]}</small></div>
      ${member.account_id === viewer ? '' : `<details><summary>Denunciar</summary><form method="post" action="${base}/reports">
        <input type="hidden" name="account" value="${member.account_id}"><label>Motivo<select name="reason">${reasons}</select></label>
        <button class="secondary">Enviar denúncia</button></form></details>
        <form method="post" action="/community-blocks" data-confirm="Bloquear ${e(member.name)}?">
          <input type="hidden" name="account" value="${member.account_id}"><input type="hidden" name="action" value="block">
          <input type="hidden" name="back" value="${base}/members"><button class="secondary">Bloquear</button></form>`}
    </li>`).join('')}</ul>
  </main>`);
}

const actionLabels: Record<string, string> = {
  approve: 'aprovou', decline: 'recusou', mute: 'silenciou', unmute: 'removeu o silêncio de', expel: 'expulsou', remove: 'removeu',
  unban: 'revogou a expulsão de', promote: 'nomeou moderador', demote: 'destituiu', 'delete-message': 'apagou mensagem de', 'delete-reply': 'apagou resposta de',
  dismiss: 'arquivou denúncia contra', room: 'criou a sala', visibility: 'alterou a visibilidade para'
};

export function moderationPage(community: Community, queue: NonNullable<Awaited<ReturnType<typeof moderationQueue>>>, message = '', error = false) {
  const base = `/communities/${community.id}`;
  const act = (target: string, action: string, label: string, extra = '', confirm = '') =>
    `<form method="post" action="${base}/moderation"${confirm ? ` data-confirm="${e(confirm)}"` : ''}>
      <input type="hidden" name="target" value="${target}"><input type="hidden" name="action" value="${action}">${extra}
      <button class="secondary">${label}</button></form>`;
  const minutes = '<label>Minutos<input name="minutes" type="number" min="1" max="10080" value="60" required></label>';
  return page(`Moderação · ${community.name}`, `<main id="main-content" class="access-panel communities moderation" tabindex="-1">
    ${header()}
    <h1>Moderação de ${e(community.name)}</h1>
    <p><a href="${base}">Voltar às salas</a></p>
    ${status(message, error)}
    <section aria-labelledby="requests"><h2 id="requests">Pedidos de entrada</h2>
      ${queue.requests.length ? `<ul>${queue.requests.map(item => `<li><strong>${e(item.name)}</strong>
        ${act(item.account_id, 'approve', 'Aprovar', `<input type="hidden" name="version" value="${item.access_version}">`)}
        ${act(item.account_id, 'decline', 'Recusar', `<input type="hidden" name="version" value="${item.access_version}">`)}</li>`).join('')}</ul>`
        : '<p>Nenhum pedido pendente.</p>'}
    </section>
    <section aria-labelledby="reports"><h2 id="reports">Denúncias abertas</h2>
      <p><small>Quem denunciou não é exibido. Casos contra você não aparecem aqui.</small></p>
      ${queue.reports.length ? `<ul>${queue.reports.map(item => `<li><div><strong>${e(item.target)}</strong> · ${reportReasons[item.reason]}
        ${item.message_id || item.reply_id ? `<blockquote>${item.excerpt === null ? `<em>${item.reply_id ? 'Resposta já removida.' : 'Mensagem já removida.'}</em>` : e(item.excerpt)}</blockquote>` : '<small>Denúncia sobre a pessoa</small>'}${item.reply_id ? '<small>Resposta em fio</small>' : ''}</div>
        <form method="post" action="${base}/reports/${item.id}/decision" data-confirm="Aplicar esta decisão?">
          <label>Decisão<select name="decision"><option value="dismiss">Arquivar</option>
            ${item.message_id ? '<option value="delete-message">Apagar a mensagem</option>' : item.reply_id ? '<option value="delete-message">Apagar a resposta</option>' : ''}
            <option value="mute">Silenciar</option><option value="expel">Expulsar</option></select></label>
          ${minutes}<button class="secondary">Decidir</button></form></li>`).join('')}</ul>` : '<p>Nenhuma denúncia aberta.</p>'}
    </section>
    <section aria-labelledby="sanctions"><h2 id="sanctions">Membros e sanções</h2>
      <ul>${queue.members.map(item => `<li><div><strong>${e(item.name)}</strong> <small>${roleLabels[item.role]}${item.state === 'expelled' ? ' · expulso' : ''}${item.muted_until ? ` · silenciado até ${dateFormatter.format(item.muted_until)}` : ''}</small></div>
        ${item.role === 'owner' ? '' : item.state === 'expelled' ? (queue.role === 'owner' ? act(item.account_id, 'unban', 'Revogar expulsão') : '') :
          (queue.role === 'owner' || item.role === 'member') ? `
          ${item.muted_until ? act(item.account_id, 'unmute', 'Remover silêncio') : act(item.account_id, 'mute', 'Silenciar', minutes)}
          ${act(item.account_id, 'remove', 'Remover', '', `Remover ${item.name} da comunidade?`)}
          ${act(item.account_id, 'expel', 'Expulsar', '', `Expulsar ${item.name}? A pessoa não poderá voltar sem a revisão do dono.`)}
          ${queue.role === 'owner' ? act(item.account_id, item.role === 'moderator' ? 'demote' : 'promote', item.role === 'moderator' ? 'Destituir moderador' : 'Nomear moderador') : ''}` : ''}
      </li>`).join('')}</ul>
    </section>
    <section aria-labelledby="history"><h2 id="history">Histórico de moderação</h2>
      ${queue.actions.length ? `<ol>${queue.actions.map(item => `<li><time datetime="${item.created_at.toISOString()}">${dateFormatter.format(item.created_at)}</time>
        ${e(item.actor ?? 'Conta removida')} ${actionLabels[item.action] ?? e(item.action)} ${e(item.target ?? '')} ${e(item.detail)}</li>`).join('')}</ol>` : '<p>Sem registros.</p>'}
    </section>
  </main>`);
}

export function blocksPage(blocks: { account_id: string; name: string }[]) {
  return page('Bloqueados', `<main id="main-content" class="access-panel communities" tabindex="-1">
    ${header()}
    <h1>Pessoas bloqueadas</h1>
    <p>O bloqueio é pessoal: só você deixa de ver essas pessoas nas comunidades. Ninguém é avisado.</p>
    ${blocks.length ? `<ul>${blocks.map(item => `<li><strong>${e(item.name)}</strong>
      <form method="post" action="/community-blocks"><input type="hidden" name="account" value="${item.account_id}">
        <input type="hidden" name="action" value="unblock"><button class="secondary">Desbloquear</button></form></li>`).join('')}</ul>`
      : '<p>Você não bloqueou ninguém.</p>'}
  </main>`);
}
