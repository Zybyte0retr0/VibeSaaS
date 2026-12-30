// Navigation state belongs to this document only. The only thing kept in web storage is the unsent message draft below:
// sessionStorage (this tab only), channel/thread/direct composers only (never AI chats), erased once confirmed and on logout.
const drafts = new Map();
const read = new Map();
function element(tag, content, className = '') {
  const node = document.createElement(tag);
  node.textContent = content;
  if (className) node.className = className;
  return node;
}


// Mensagens seguidas da mesma pessoa em até 5 minutos viram um bloco (no máximo 4). Vale para canais e comunidades.
function groupArticle(article) {
  const previous = article.previousElementSibling;
  const time = article.querySelector('time');
  if (Number(previous?.dataset.run ?? 1) < 4 && article.dataset.group && previous?.dataset.group === article.dataset.group &&
      Math.abs(Date.parse(time.dateTime) - Date.parse(previous.querySelector('time').dateTime)) < 300000) {
    article.dataset.run = String(Number(previous.dataset.run ?? 1) + 1);
    article.classList.add('continued');
  }
}
// Na linha fica só a hora (a data está no separador de dia); a data completa vai para a dica.
function shortTime(article) {
  const time = article.querySelector('time');
  if (time.title) return;
  time.title = time.textContent;
  time.textContent = time.textContent.split(' ').at(-1);
}
function tidyArticle(article) {
  groupArticle(article);
  const link = article.querySelector('a.open-thread');
  if (link) {
    link.title = link.textContent;
    link.setAttribute('aria-label', link.textContent);
    const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    arrow.setAttribute('viewBox', '0 0 24 24');
    arrow.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(arrow.namespaceURI, 'path');
    path.setAttribute('d', 'M10 5l-7 6 7 6v-4c5 0 8 1 11 6-1-8-5-10-11-10z');
    arrow.append(path);
    link.replaceChildren(arrow, element('span', link.textContent, 'action-label'));
  }
  shortTime(article);
}
function decorate(article) {
  tidyArticle(article);
  if (article.hasAttribute('data-deleted')) return;
  const text = article.querySelector('p');
  renderText(text, text.textContent);
}

// links:início — cópia de apps/web/src/links.ts (um teste confere os dois lados).
const linkCandidate = /(https?:\/\/[^\s<>"']+)/gi;
const linkHidden = /[\x00-\x1f\x7f-\x9f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/;
const linkPairs = { ')': '(', ']': '[', '}': '{' };
function trimLink(url) {
  let end = url.length;
  while (end) {
    const last = url[end - 1];
    if ('.,;:!?*`…“”‘’»›。'.includes(last)) end--;
    else if (Object.hasOwn(linkPairs, last) && url.slice(0, end).split(linkPairs[last]).length < url.slice(0, end).split(last).length) end--;
    else break;
  }
  return url.slice(0, end);
}
function safeLink(url) {
  if (url.length > 2048 || linkHidden.test(url)) return false;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}
function splitLinks(text) {
  const parts = [];
  const add = (value, link) => {
    if (!value) return;
    const previous = parts.at(-1);
    if (!link && previous && !previous.link) previous.text += value;
    else parts.push({ text: value, link });
  };
  for (const [index, part] of text.split(linkCandidate).entries()) {
    if (index % 2 === 0) { add(part, false); continue; }
    const url = trimLink(part);
    add(url, safeLink(url));
    add(part.slice(url.length), false);
  }
  return parts;
}
// links:fim
const inDesktop = /\bElectron\//.test(navigator.userAgent);

// Texto da mensagem: links, menções em destaque e blocos de código com cópia. Sempre por nós de texto, nunca por HTML.
function renderText(text, source) {
  const fence = /^`{3}([\w+#.-]{0,32})[ \t]*\r?\n([\s\S]*?)^`{3}[ \t]*\r?$/gm;
  const content = document.createDocumentFragment();
  let start = 0;
  function prose(value) {
    for (const piece of splitLinks(value)) {
      // No app de computador a janela recusa abrir endereços: fica como texto, igual ao Feed.
      if (!piece.link || inDesktop) { marks(piece.text); continue; }
      const link = element('a', piece.text);
      link.href = piece.text;
      link.target = '_blank';
      link.rel = 'noopener noreferrer nofollow';
      content.append(link);
    }
  }
  function marks(value) {
    const parts = value.split(/(^@[\p{L}\d_-]+|(?<=\s)@[\p{L}\d_-]+)/gu);
    for (const [i, part] of parts.entries()) content.append(i % 2 ? element('mark', part) : part);
  }
  for (const match of source.matchAll(fence)) {
    prose(source.slice(start, match.index));
    const block = element('span', '', 'snippet');
    const label = element('span', match[1] || 'Código', 'language');
    const copy = element('button', 'Copiar', 'copy-code');
    copy.type = 'button';
    copy.setAttribute('aria-label', 'Copiar bloco de código');
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(match[2]);
        copy.textContent = 'Copiado';
      } catch {
        copy.textContent = 'Selecione e copie';
      }
    };
    label.append(copy);
    block.append(label, element('code', match[2]));
    content.append(block);
    start = match.index + match[0].length;
  }
  prose(source.slice(start));
  text.replaceChildren(content);
}

// Fixadas: formulário nativo (Fixar/Desafixar) que o servidor confere de novo; só existe para quem administra o canal (data-pin).
function pinForm(history, id, pinned) {
  const form = element('form', '', 'pin-form');
  form.method = 'post';
  form.action = history.dataset.pin;
  const field = (name, value) => { const input = document.createElement('input'); input.type = 'hidden'; input.name = name; input.value = value; return input; };
  const button = element('button', pinned ? 'Desafixar' : 'Fixar', 'secondary');
  button.setAttribute('aria-pressed', String(pinned));
  form.append(field('id', id), field('pin', pinned ? '0' : '1'), button);
  return form;
}

// Lista do topo do canal ao vivo, a partir do evento `updated` (campos `pinned` e `author`). No máximo 5, a mais nova em cima.
function syncPin(history, change) {
  const panel = document.querySelector('[data-pins]');
  if (!panel || change.root) return;
  const list = panel.querySelector('ul');
  const id = String(change.id);
  const item = [...list.children].find(entry => entry.dataset.pinId === id);
  const article = history.querySelector('article[data-id="' + CSS.escape(id) + '"]:not([data-root])');
  const pinned = change.pinned === true && !change.deleted;
  if (article) {
    article.toggleAttribute('data-pinned', pinned);
    const old = article.querySelector('.pin-form');
    if (old && history.dataset.pin) old.replaceWith(pinForm(history, id, pinned));
  }
  if (!pinned) {
    item?.remove();
  } else {
    const entry = item ?? document.createElement('li');
    entry.dataset.pinId = id;
    entry.replaceChildren(element('strong', change.author ?? article?.querySelector('.message strong')?.textContent ?? ''), element('p', change.body));
    const actions = element('span', '', 'pin-actions');
    const view = element('a', 'Ver na conversa');
    if (article) view.href = '#m-channel-' + id;
    else {
      const stream = new URL(history.dataset.events, location.href);
      view.href = '/?' + new URLSearchParams({ channel: stream.searchParams.get('channel') ?? '', workspace: stream.searchParams.get('workspace') ?? '', before: String(BigInt(id) + 1n) }) + '#m-channel-' + id;
    }
    actions.append(view);
    if (history.dataset.pin) {
      const form = pinForm(history, id, true);
      form.classList.remove('pin-form');
      actions.append(form);
    }
    entry.append(actions);
    if (!item) list.prepend(entry);
    while (list.children.length > 5) list.lastElementChild.remove();
  }
  panel.hidden = list.children.length === 0;
}

// Edição e exclusão ao vivo: troca só o texto e os sinais do artigo já na tela (sem recriar nem mover o artigo).
function applyUpdate(history, change) {
  if (typeof change.pinned === 'boolean') syncPin(history, change);
  const article = history.querySelector('article[data-id="' + CSS.escape(String(change.id)) + '"]' + (change.root ? '[data-root]' : ':not([data-root])'));
  if (!article) return;
  const message = article.querySelector('.message');
  const text = message.querySelector('p');
  if (change.deleted) {
    article.setAttribute('data-deleted', '');
    text.className = 'deleted';
    text.textContent = 'Mensagem apagada.';
    message.querySelector('.edited')?.remove();
    for (const gone of message.querySelectorAll('.msg-tools, .msg-extra, .reactions, .react-add, .pin-form')) gone.remove();
    if (!message.querySelector('.msg-actions > :not(.msg-close)')) message.querySelector('.msg-bar')?.remove();
    return;
  }
  const tools = message.querySelector('.msg-tools');
  const field = tools?.querySelector('textarea');
  if (field && !tools.open) field.value = change.body;
  if (change.edited && !message.querySelector('.edited')) {
    const mark = element('small', '(editado)', 'edited');
    text.after(mark);
  }
  renderText(text, change.body);
  if (Array.isArray(change.reactions)) renderReactions(history, article, change.reactions);
}

// Reações: a mesma lista fechada do servidor (apps/web/src/reaction-codes.ts; um teste confere os dois lados).
// Tudo por nós de texto e formulários nativos; o servidor decide e confere de novo.
const reactionCatalog = [
  ['up', '\u{1F44D}', 'Curtir'], ['heart', '\u2764\uFE0F', 'Amei'], ['laugh', '\u{1F602}', 'Engraçado'],
  ['party', '\u{1F389}', 'Comemorar'], ['eyes', '\u{1F440}', 'Estou vendo'], ['done', '\u2705', 'Feito']
];

function reactionContext(history, article) {
  const stream = new URL(history.dataset.events, location.href);
  const kind = article.hasAttribute('data-root') ? 'channel' : { '/direct/events': 'direct', '/threads/events': 'thread' }[stream.pathname] ?? 'channel';
  const query = '?workspace=' + encodeURIComponent(stream.searchParams.get('workspace') ?? '') + '&v=' + encodeURIComponent(stream.searchParams.get('v') ?? '');
  return { kind, query, root: article.hasAttribute('data-root'), id: article.dataset.id };
}

function reactionForm(context, code, glyph, label, pressed, count) {
  const form = document.createElement('form');
  form.method = 'post';
  form.action = '/messages/react' + context.query;
  form.className = 'react-form';
  form.dataset.code = code;
  for (const [name, value] of [['kind', context.kind], ['id', context.id], ...(context.root ? [['from', 'thread']] : []), ['code', code]]) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.append(input);
  }
  const button = document.createElement('button');
  button.className = 'reaction';
  button.title = label;
  if (count === undefined) button.setAttribute('aria-label', label);
  else {
    button.setAttribute('aria-pressed', String(pressed));
    button.setAttribute('aria-label', label + ', ' + count + (count === 1 ? ' pessoa' : ' pessoas'));
  }
  const face = element('span', glyph);
  face.setAttribute('aria-hidden', 'true');
  button.append(face);
  if (count !== undefined) button.append(element('span', String(count), 'count'));
  form.append(button);
  return form;
}

// Refaz as contagens de reações do artigo. `list`: [{code, count, mine?}]. Sem `mine` (evento de outra pessoa), mantém as marcas desta conta.
function renderReactions(history, article, list, closeMenu = false) {
  if (!history.hasAttribute('data-react') || article.hasAttribute('data-deleted')) return;
  const old = article.querySelector('.reactions');
  const pressed = new Set([...(old?.querySelectorAll('.reaction[aria-pressed="true"]') ?? [])].map(button => button.closest('form').dataset.code));
  const context = reactionContext(history, article);
  const bar = element('div', '', 'reactions');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Reações');
  const known = new Map(reactionCatalog.map(item => [item[0], item]));
  const sorted = list.filter(item => known.has(item.code) && Number(item.count) > 0)
    .sort((a, b) => reactionCatalog.findIndex(x => x[0] === a.code) - reactionCatalog.findIndex(x => x[0] === b.code));
  for (const item of sorted) {
    const [code, glyph, label] = known.get(item.code);
    bar.append(reactionForm(context, code, glyph, label, item.mine ?? pressed.has(code), Number(item.count)));
  }
  if (!sorted.length) old?.remove();
  else if (old) old.replaceWith(bar);
  else (article.querySelector('.edited') ?? article.querySelector('.message p')).after(bar);
  if (!closeMenu) return;
  const menu = article.querySelector('.react-add');
  if (menu) menu.open = false;
  const sheet = article.querySelector('.msg-actions');
  try { if (sheet?.matches(':popover-open')) sheet.hidePopover(); } catch { /* navegador sem popover */ }
}

// O "+" da barra de ações de uma mensagem recebida ao vivo, igual ao da página.
function reactionMenu(history, article) {
  const context = reactionContext(history, article);
  const menu = element('details', '', 'react-add');
  const summary = element('summary', '+');
  summary.setAttribute('aria-label', 'Adicionar reação');
  summary.title = 'Reagir';
  const choices = element('div', '', 'react-menu');
  for (const [code, glyph, label] of reactionCatalog) choices.append(reactionForm(context, code, glyph, label));
  menu.append(summary, choices);
  return menu;
}

// Mesma estrutura de messageActions no servidor (views.ts).
function actionBar(history, id, author, actions) {
  const stream = new URL(history.dataset.events, location.href);
  const kind = { '/direct/events': 'direct', '/threads/events': 'thread' }[stream.pathname] ?? 'channel';
  return actionSheet('actions-' + kind + '-' + id, author, actions);
}

// Mesma estrutura de actionSheet no servidor (views.ts).
function actionSheet(target, author, actions) {
  const toggle = (content, className, action) => {
    const button = element('button', '', className);
    button.type = 'button';
    button.setAttribute('popovertarget', target);
    if (action) button.setAttribute('popovertargetaction', action);
    button.append(content);
    return button;
  };
  const dots = element('span', '⋯');
  dots.setAttribute('aria-hidden', 'true');
  const more = toggle(dots, 'msg-more');
  more.setAttribute('aria-label', 'Opções de ' + author);
  const sheet = element('div', '', 'msg-actions');
  sheet.id = target;
  sheet.setAttribute('popover', '');
  sheet.setAttribute('role', 'group');
  sheet.setAttribute('aria-label', 'Ações de ' + author);
  sheet.append(...actions, toggle('Fechar', 'msg-close secondary', 'hide'));
  const bar = element('div', '', 'msg-bar');
  bar.setAttribute('aria-live', 'off');
  bar.append(more, sheet);
  return bar;
}

// Painéis abertos dentro da barra ou da folha: rola até caberem na tela; Esc fecha o painel e devolve o foco a quem o abriu.
function setupMessagePanels(box) {
  box.addEventListener('toggle', event => {
    if (event.target.matches?.('.msg-tools[open], .msg-extra[open], .react-add[open]')) event.target.querySelector('.msg-panel, .react-menu')?.scrollIntoView({ block: 'nearest' });
  }, true);
  box.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const panel = event.target.closest?.('.msg-actions')?.querySelector('details[open]');
    if (!panel) return;
    event.preventDefault();
    event.stopPropagation();
    panel.open = false;
    panel.querySelector('summary').focus();
  });
}

// Alternar sem recarregar: o servidor devolve as reações com as marcas desta conta. Sem script, o formulário navega e volta à mensagem.
function setupReactions(history, status) {
  history.addEventListener('submit', async event => {
    const form = event.target.closest?.('.react-form');
    if (!form) return;
    event.preventDefault();
    const article = form.closest('article');
    const buttons = article.querySelectorAll('.react-form button');
    buttons.forEach(button => { button.disabled = true; });
    try {
      const response = await fetch(form.action, {
        method: 'POST', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(new FormData(form))
      });
      if (response.status === 429) throw new Error('Muitas reações em pouco tempo. Aguarde um minuto.');
      if (!response.ok) throw new Error('Não foi possível reagir a esta mensagem.');
      const data = await response.json();
      status.textContent = '';
      renderReactions(history, article, Array.isArray(data.reactions) ? data.reactions : [], true);
      buttons.forEach(button => { button.disabled = false; });
    } catch (error) {
      status.textContent = error instanceof Error && error.message.startsWith('Muitas') ? error.message : 'Não foi possível reagir a esta mensagem.';
      buttons.forEach(button => { button.disabled = false; });
    }
  });
}

// "Opções" (editar e apagar) de uma mensagem própria recebida ao vivo, igual à da página: formulários nativos, texto só por nós de texto.
// O servidor decide (mine) e confere de novo ao receber o formulário. Endereço, workspace e revisão vêm da URL do próprio stream.
function ownTools(events, id, body) {
  const stream = new URL(events, location.href);
  const kind = { '/direct/events': 'direct', '/threads/events': 'thread' }[stream.pathname] ?? 'channel';
  const query = '?workspace=' + encodeURIComponent(stream.searchParams.get('workspace') ?? '') + '&v=' + encodeURIComponent(stream.searchParams.get('v') ?? '');
  function hidden(name, value) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    return input;
  }
  function form(action, ...children) {
    const node = document.createElement('form');
    node.method = 'post';
    node.action = action + query;
    node.append(hidden('kind', kind), hidden('id', id), ...children);
    return node;
  }
  const details = element('details', '', 'msg-tools');
  const label = element('label', 'Editar mensagem');
  const field = document.createElement('textarea');
  field.name = 'body';
  field.required = true;
  field.maxLength = 2000;
  field.rows = 3;
  field.value = body;
  label.append(field);
  const save = element('button', 'Salvar edição', 'secondary');
  const remove = element('button', 'Apagar mensagem', 'secondary danger');
  const erase = form('/messages/delete', remove);
  erase.dataset.confirm = 'Apagar esta mensagem para todos? Não dá para desfazer.';
  const panel = element('div', '', 'msg-panel');
  panel.append(form('/messages/edit', label, save), erase);
  details.append(element('summary', 'Opções'), panel);
  return details;
}

// "Mais" de uma mensagem recebida ao vivo, igual ao da página (extraMenu em views.ts).
function extraMenu(history, article) {
  const hidden = (name, value) => { const input = document.createElement('input'); input.type = 'hidden'; input.name = name; input.value = value; return input; };
  const kind = reactionContext(history, article).kind;
  const panel = element('div', '', 'msg-panel');
  const form = (className, action, label, ...fields) => {
    const node = element('form', '', className);
    node.method = 'post';
    node.action = action;
    node.append(hidden('kind', kind), hidden('id', article.dataset.id), ...fields, element('button', label, 'secondary'));
    return node;
  };
  panel.append(form('save-form', history.dataset.save, 'Salvar', hidden('save', '1')));
  if (history.dataset.unread) panel.append(form('unread-form', history.dataset.unread, 'Marcar como não lida'));
  const details = element('details', '', 'msg-extra');
  details.append(element('summary', 'Mais'), panel);
  return details;
}

function setSavedButton(history, kind, id, saved) {
  for (const form of history.querySelectorAll('.save-form')) {
    if (form.elements.kind.value !== kind || form.elements.id.value !== String(id)) continue;
    form.elements.save.value = saved ? '0' : '1';
    form.querySelector('button').textContent = saved ? 'Remover dos salvos' : 'Salvar';
  }
}

// Daqui para baixo está "não lida": linha na conversa. `listen` para de marcar como lida pelo evento.
function keepUnread(history, id) {
  history.querySelector('.unread-from')?.classList.remove('unread-from');
  history.querySelector('article[data-id="' + CSS.escape(String(id)) + '"]:not([data-root])')?.classList.add('unread-from');
  history.dispatchEvent(new CustomEvent('keep-unread', { detail: String(id) }));
}

// Salvar e marcar como não lida sem recarregar. Sem script, os formulários navegam e voltam à mensagem.
function setupExtras(history, status) {
  history.addEventListener('submit', async event => {
    const form = event.target.closest?.('.save-form, .unread-form');
    if (!form) return;
    event.preventDefault();
    const button = form.querySelector('button');
    const saving = form.classList.contains('save-form');
    button.disabled = true;
    try {
      const response = await fetch(form.action, {
        method: 'POST', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(new FormData(form))
      });
      if (!response.ok) throw new Error(await response.text());
      const data = await response.json();
      if (saving) setSavedButton(history, form.elements.kind.value, form.elements.id.value, data.saved === true);
      else keepUnread(history, form.elements.id.value);
      const sheet = form.closest('.msg-actions');
      form.closest('details').open = false;
      try { if (sheet?.matches(':popover-open')) sheet.hidePopover(); } catch { /* navegador sem popover */ }
      status.textContent = saving ? (data.saved ? 'Mensagem salva.' : 'Removida dos salvos.') : 'Marcada como não lida.';
    } catch {
      status.textContent = saving ? 'Não foi possível salvar esta mensagem.' : 'Não foi possível marcar como não lida.';
    }
    button.disabled = false;
  });
}

// Mudanças feitas em outra aba ou aparelho. Silenciar: ícone e tom apagado no item da lista, e o texto do menu da conversa aberta.
function applyPersonal(history, change) {
  if (change.type === 'saved') return setSavedButton(history, change.kind, change.id, change.saved === true);
  if (change.type === 'unread') {
    if (change.room === document.querySelector('[data-room][aria-current]')?.dataset.room) keepUnread(history, change.id);
    return;
  }
  if (change.type !== 'mute') return;
  const target = CSS.escape(String(change.target));
  const item = document.querySelector('[data-room="' + target + '"]');
  if (item) {
    item.classList.toggle('muted', change.muted === true);
    item.querySelector('.mute-mark')?.remove();
    item.querySelector('.badge')?.remove();
    if (change.muted) {
      const mark = element('span', '', 'mute-mark');
      mark.append(muteIcon(), element('span', ' (silenciado)', 'sr-only'));
      item.append(mark);
    }
  }
  const menu = document.querySelector('[data-mute="' + target + '"] > summary');
  if (menu) menu.textContent = change.label;
}

function muteIcon() {
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', width: '20', height: '20', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75', 'aria-hidden': 'true' })) icon.setAttribute(name, value);
  const path = document.createElementNS(icon.namespaceURI, 'path');
  path.setAttribute('d', 'M6 9a6 6 0 0 1 9.5-4.9 M18 9v4l2 3H8 M4 16l2-3V9 M10 20a2 2 0 0 0 4 0 M3 3l18 18');
  icon.append(path);
  return icon;
}

function setupChannelFilter(aside) {
  const filter = aside.querySelector('.channel-search');
  if (!filter) return;
  const info = aside.querySelector('[data-filter-info]');
  const links = [...aside.querySelectorAll('[data-channel]')];
  const groups = [...aside.querySelectorAll('.channel-group')];
  filter.oninput = () => {
    const query = filter.value.trim().toLowerCase().replace(/^#/, '');
    for (const link of links) link.hidden = !link.dataset.channel.includes(query);
    for (const group of groups) {
      group.hidden = !group.querySelector('a:not([hidden])');
      if (query && !group.hidden) group.open = true;
    }
    const count = links.filter(link => !link.hidden).length;
    info.textContent = query ? (count ? 'Resultados: ' + count : 'Nenhum canal encontrado') : '';
  };
  filter.onkeydown = event => {
    if (event.key === 'Enter' && filter.value.trim()) links.find(link => !link.hidden)?.click();
    if (event.key === 'Escape' && filter.value) {
      event.stopPropagation();
      filter.value = '';
      filter.oninput();
    }
  };
}

// Presença e digitação efêmeras: nada fica no navegador além do estado desta tela. Sem polling: só eventos do SSE.
function setupPresence(stream, history) {
  const line = document.querySelector('[data-presence]');
  if (!line) return;
  const online = line.querySelector('.presence-online');
  const typing = line.querySelector('.presence-typing');
  const typers = new Map();
  let hidden = false;
  function show() { line.hidden = hidden || (!online.textContent && !typing.textContent); }
  function renderTyping() {
    const names = [...typers.keys()];
    typing.textContent = !names.length ? '' : names.length === 1 ? names[0] + ' está digitando…'
      : names.length === 2 ? names[0] + ' e ' + names[1] + ' estão digitando…' : 'Várias pessoas estão digitando…';
    show();
  }
  stream.addEventListener('presence', event => {
    const data = JSON.parse(event.data);
    hidden = data.hidden === true;
    if (hidden) { typers.forEach(timer => clearTimeout(timer)); typers.clear(); online.textContent = ''; renderTyping(); return; }
    online.textContent = data.count ? data.count + (data.count === 1 ? ' pessoa online' : ' pessoas online') +
      (data.names.length ? ': ' + data.names.join(', ') : '') : '';
    online.title = online.textContent;
    show();
  });
  stream.addEventListener('typing', event => {
    if (hidden) return;
    const name = String(JSON.parse(event.data).name ?? '');
    if (!name) return;
    clearTimeout(typers.get(name));
    typers.set(name, setTimeout(() => { typers.delete(name); renderTyping(); }, 6000));
    renderTyping();
  });
  // Quem enviou a mensagem deixa de estar "digitando".
  stream.addEventListener('message', event => {
    try {
      const name = JSON.parse(event.data).author;
      if (typers.has(name)) { clearTimeout(typers.get(name)); typers.delete(name); renderTyping(); }
    } catch { /* quadro inválido é ignorado */ }
  });
  const field = document.querySelector('.composer textarea');
  const base = new URL(history.dataset.events, location.href);
  const kinds = { '/direct/events': 'direct', '/events': 'channel', '/threads/events': 'thread' };
  const kind = kinds[base.pathname];
  const target = kind === 'direct' ? base.searchParams.get('conversation') : base.searchParams.get('channel');
  const parent = kind === 'thread' ? base.searchParams.get('message') : null;
  if (!field || !target || !kind || (kind === 'thread' && !parent)) return;
  let lastSent = 0;
  field.addEventListener('input', () => {
    const now = Date.now();
    if (hidden || !field.value.trim() || now - lastSent < 3000) return;
    lastSent = now;
    const body = new URLSearchParams({ kind, target });
    if (parent) body.set('parent', parent);
    const workspace = base.searchParams.get('workspace');
    fetch('/typing' + (workspace ? '?workspace=' + encodeURIComponent(workspace) : ''), {
      method: 'POST', body, credentials: 'same-origin', keepalive: true
    }).catch(() => {});
  });
}

const draftPrefix = 'tb-draft:';
function stored(key, value) {
  try {
    if (value === undefined) return JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (value === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, JSON.stringify(value));
  } catch { /* storage blocked: the form still works */ }
  return null;
}

// Keeps the typed text across errors, an expired session, a dropped network and reloads. The form's send key travels with the text,
// so sending it again cannot duplicate the message. Nothing is ever resent automatically.
function keepDraft() {
  const key = document.querySelector('.composer input[data-draft]');
  const field = document.querySelector('.composer textarea');
  if (!key || !field) return;
  const slot = draftPrefix + key.dataset.draft;
  const saved = stored(slot);
  if (saved) {
    const confirmed = key.dataset.confirmed.split(' ').includes(saved.key);
    if (confirmed && (saved.sent === undefined || saved.sent === saved.text)) stored(slot, null);
    else {
      field.value = saved.text;
      if (!confirmed) key.value = saved.key;
    }
  }
  const save = sent => stored(slot, field.value ? { text: field.value, key: key.value, sent } : null);
  if (field.value) save(stored(slot)?.sent);
  field.addEventListener('input', () => save(stored(slot)?.sent));
  field.form.addEventListener('submit', () => save(field.value));
}

// dias:início — a mesma regra de apps/web/src/days.ts (um teste confere os dois lados).
const dayKeyFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayLongFormat = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
const dayKey = at => dayKeyFormat.format(at);
function dayLabel(key, now = new Date()) {
  const today = dayKey(now);
  if (key === today) return 'Hoje';
  if (key === new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10)) return 'Ontem';
  return dayLongFormat.format(new Date(key + 'T12:00:00Z'));
}
// dias:fim
const daySelector = '.day-separator:not([data-root])';

// "Hoje" e "Ontem" mudam à meia-noite: refaz os rótulos sem o leitor de tela anunciar a troca.
function relabelDays() {
  for (const mark of document.querySelectorAll('.day-separator')) {
    const label = dayLabel(mark.dataset.day);
    if (mark.textContent === label) continue;
    const box = mark.closest('[aria-live="polite"]');
    box?.setAttribute('aria-live', 'off');
    mark.textContent = label;
    if (box) setTimeout(() => box.setAttribute('aria-live', 'polite'), 500);
  }
}
setInterval(relabelDays, 60000);
document.addEventListener('visibilitychange', relabelDays);

// Antes de acrescentar uma mensagem nova: separador quando ela é a primeira de um dia posterior ao último mostrado.
function appendDay(box, createdAt) {
  relabelDays();
  const key = dayKey(new Date(createdAt));
  const marks = box.querySelectorAll(daySelector);
  if (marks.length && key <= marks[marks.length - 1].dataset.day) return;
  const mark = element('div', dayLabel(key), 'day-separator');
  mark.dataset.day = key;
  box.append(mark);
}

// Ao juntar duas páginas do mesmo dia, fica só o separador de cima.
function joinDays(box) {
  let last = '';
  for (const mark of box.querySelectorAll(daySelector)) {
    if (mark.dataset.day <= last) mark.remove();
    else last = mark.dataset.day;
  }
}

// "Mensagens mais antigas": o link abre a página anterior (é o que acontece sem script). Aqui a mesma página é pedida e só as
// mensagens entram no topo, sem mover o que se está lendo. Cada pedido passa de novo por todas as checagens do servidor.
// Vale para canal, thread, conversa direta, sala e fio de comunidade (este arquivo é carregado em todas as páginas).
const olderLimit = 500; // acima disto o link volta a navegar: a página não cresce sem limite.
document.addEventListener('click', async event => {
  const link = event.target.closest?.('a[data-older]');
  if (!link || event.defaultPrevented || event.button || event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
  const box = link.closest('.history, .community-history');
  if (!box) return;
  if (box.dataset.loading) return event.preventDefault();
  if (box.querySelectorAll('article:not([data-root])').length >= olderLimit) return;
  event.preventDefault();
  let note = box.parentElement.querySelector(':scope > .older-status');
  if (!note) {
    note = element('p', '', 'older-status sr-only');
    note.setAttribute('role', 'status');
    box.before(note);
  }
  note.textContent = '';
  box.dataset.loading = '1';
  link.setAttribute('aria-disabled', 'true');
  link.textContent = 'Carregando…';
  const failed = message => {
    delete box.dataset.loading;
    link.removeAttribute('aria-disabled');
    link.textContent = 'Mensagens mais antigas';
    note.classList.remove('sr-only');
    note.textContent = message;
    box.dispatchEvent(new CustomEvent('older-failed'));
  };
  let page;
  try {
    const response = await fetch(link.href, { credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (response.status === 429) return failed('Muitos pedidos seguidos. Aguarde um pouco e tente de novo.');
    // Acesso perdido, sessão encerrada ou endereço inválido: a navegação normal mostra o que o servidor responder.
    if ([400, 401, 403, 404].includes(response.status)) return location.assign(link.href);
    if (!response.ok) throw new Error();
    page = new DOMParser().parseFromString(await response.text(), 'text/html');
  } catch {
    return failed('Não foi possível carregar. Tente novamente.');
  }
  if (!box.isConnected) return; // trocou de conversa enquanto carregava
  const next = page.querySelector(box.classList.contains('history') ? '.history' : '.community-history');
  const scope = box.closest('[data-scope]')?.dataset.scope;
  if (!next || (scope && page.querySelector('[data-scope]')?.dataset.scope !== scope)) return location.assign(link.href);
  const present = new Set([...box.querySelectorAll('article[data-id]:not([data-root])')].map(article => article.dataset.id));
  const incoming = [...next.querySelectorAll(`:scope > ${daySelector}, :scope > article[data-id]:not([data-root])`)].filter(node => !present.has(node.dataset.id));
  const added = incoming.filter(node => node.dataset.id !== undefined);
  const anchor = box.querySelector(':scope > article[data-id]:not([data-root])');
  const top = anchor?.getBoundingClientRect().top;
  const holder = link.closest('[data-older-box]');
  const live = box.getAttribute('aria-live');
  // O leitor de tela ouve só o resumo, não cada mensagem antiga.
  if (live) box.setAttribute('aria-live', 'off');
  const fresh = next.querySelector('[data-older-box]') ?? element('p', 'Início da conversa', 'older history-start');
  holder.replaceWith(fresh);
  fresh.after(...incoming);
  joinDays(box);
  box.dispatchEvent(new CustomEvent('older-loaded', { detail: added }));
  delete box.dataset.loading;
  // O foco fica na mensagem que era a primeira: o que se lia não se move e Shift+Tab leva às recém-carregadas.
  if (anchor) {
    anchor.tabIndex = -1;
    anchor.focus({ preventScroll: true });
    box.scrollTop += anchor.getBoundingClientRect().top - top;
  }
  note.classList.add('sr-only');
  note.textContent = added.length + (added.length === 1 ? ' mensagem mais antiga carregada.' : ' mensagens mais antigas carregadas.') +
    (fresh.querySelector('a') ? '' : ' Início da conversa.');
  if (live) setTimeout(() => box.setAttribute('aria-live', live), 500);
});

// Abre a conversa na mensagem do endereço (#m-… ou #r-…); sem ela, no fim.
function openAt(history) {
  const target = location.hash ? document.getElementById(location.hash.slice(1)) : null;
  if (target && history.contains(target)) target.scrollIntoView({ block: 'center' });
  else history.scrollTop = history.scrollHeight;
}

document.addEventListener('submit', event => {
  if (event.target.getAttribute('action') !== '/logout') return;
  try {
    for (const name of Object.keys(sessionStorage)) if (name.startsWith(draftPrefix)) sessionStorage.removeItem(name);
  } catch { /* storage blocked */ }
});

function listen() {
  const history = document.querySelector('.history');
  const active = document.querySelector('[data-room][aria-current]')?.dataset.room;
  const saved = drafts.get(active);
  const field = document.querySelector('.composer textarea');
  if (field && saved) field.value = saved.text;
  keepDraft();
  history.querySelectorAll('article').forEach(decorate);
  // Alterações que chegam enquanto uma página antiga carrega são repetidas depois que ela entra.
  const changes = [];
  history.addEventListener('older-loaded', event => {
    event.detail.forEach(decorate);
    changes.splice(0).forEach(change => applyUpdate(history, change));
  });
  history.addEventListener('older-failed', () => { changes.length = 0; });
  if (!history.dataset.events) return () => {};
  const atEnd = () => history.scrollHeight - history.clientHeight - history.scrollTop < 32;
  const anchor = saved?.anchor && history.querySelector('[data-id="' + saved.anchor + '"]');
  if (anchor) history.scrollTop = anchor.getBoundingClientRect().top - history.getBoundingClientRect().top - saved.delta;
  // Se a âncora estava numa página antiga que não voltou, abre no fim em vez de numa posição qualquer.
  else if (saved && !saved.anchor && saved.top !== null) history.scrollTop = saved.top;
  else openAt(history);
  const banner = element('button', '', 'unread');
  banner.hidden = true;
  banner.onclick = () => { history.scrollTop = history.scrollHeight; history.focus(); };
  document.querySelector('.conversation header').append(banner);
  let unread = 0;
  const status = document.querySelector('.live-status');
  const connected = element('span', 'Ao vivo', 'connected');
  connected.hidden = true;
  banner.before(connected);
  const replyCount = history.querySelector('[data-reply-count]');
  const numberFormat = new Intl.NumberFormat('pt-BR');
  const stream = new LiveSource(history.dataset.events);
  const dateFormat = new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo'
  });
  let lastId = BigInt(new URL(history.dataset.events, location.href).searchParams.get('after'));

  // Voltando de "marcar como não lida" (?keep=1), ou marcada agora: nada aqui conta como lido até sair e voltar.
  let held = new URL(location.href).searchParams.has('keep') && !!document.querySelector('.kept');
  if (held) history.querySelector('article[id="' + CSS.escape(location.hash.slice(1)) + '"]')?.classList.add('unread-from');
  history.addEventListener('keep-unread', event => {
    held = true;
    if (active) read.set(active, BigInt(event.detail) - 1n);
  });
  function markRead() {
    if (held || !atEnd() || document.hidden) return;
    banner.hidden = true;
    unread = 0;
    if (active) read.set(active, lastId);
  }
  markRead();
  history.addEventListener('scroll', markRead);
  document.addEventListener('visibilitychange', markRead);
  stream.addEventListener('open', () => { connected.hidden = false; status.textContent = ''; });
  let stopped = false;
  stream.addEventListener('error', () => {
    if (stream.readyState === EventSource.CLOSED) return revoke();
    connected.hidden = true;
    status.textContent = 'Reconectando…';
  });
  stream.addEventListener('revoked', revoke);
  setupPresence(stream, history);
  setupReactions(history, status);
  setupExtras(history, status);
  setupMessagePanels(history);
  function revoke() {
    if (stopped) return;
    stopped = true;
    stream.close();
    drafts.clear();
    read.clear();
    banner.remove();
    connected.remove();
    history.replaceChildren();
    document.querySelector('#composer')?.remove();
    status.textContent = 'O acesso a esta conversa terminou.';
    const back = element('a', 'Escolher workspace');
    back.href = '/workspaces';
    status.append(' ', back);
  }
  // Mudanças feitas pela própria conta em outra aba ou aparelho.
  stream.addEventListener('personal', event => {
    if (stopped || !history.isConnected) return;
    try { applyPersonal(history, JSON.parse(event.data)); } catch { /* quadro inválido é ignorado */ }
  });
  stream.addEventListener('updated', event => {
    if (stopped || !history.isConnected) return;
    try {
      const change = JSON.parse(event.data);
      if (history.dataset.loading) changes.push(change);
      applyUpdate(history, change);
    } catch { /* quadro inválido é ignorado */ }
  });
  stream.addEventListener('message', event => {
    if (stopped || !history.isConnected) return;
    const id = BigInt(event.lastEventId);
    if (id <= lastId) return;
    const message = JSON.parse(event.data);
    const follow = atEnd() && !document.hidden;
    const article = element('article', '');
    article.dataset.group = message.group;
    article.dataset.id = event.lastEventId;
    const avatar = element('div', Array.from(message.author)[0]?.toUpperCase() ?? '', 'avatar');
    avatar.setAttribute('aria-hidden', 'true');
    window.talkbytePhoto?.(avatar, message.author_id, message.photo);
    const body = element('div', '', 'message');
    const time = element('time', dateFormat.format(new Date(message.created_at)));
    time.dateTime = message.created_at;
    body.append(element('strong', message.author), time);
    body.append(element('p', message.deleted ? 'Mensagem apagada.' : message.body, message.deleted ? 'deleted' : ''));
    if (message.edited && !message.deleted) body.append(element('small', '(editado)', 'edited'));
    if (message.deleted) article.setAttribute('data-deleted', '');
    const actions = [];
    if (history.hasAttribute('data-react') && !message.deleted) actions.push(reactionMenu(history, article));
    if (history.dataset.threadBase) {
      const threadUrl = new URL(history.dataset.threadBase, location.href);
      threadUrl.searchParams.set('message', event.lastEventId);
      const thread = element('a', 'Abrir thread', 'open-thread');
      thread.href = threadUrl.href;
      actions.push(thread);
    }
    if (history.dataset.pin && !message.deleted) actions.push(pinForm(history, event.lastEventId, false));
    if (message.mine && !message.deleted) actions.push(ownTools(history.dataset.events, event.lastEventId, message.body));
    if (history.dataset.save && !message.deleted) actions.push(extraMenu(history, article));
    if (actions.length) body.append(actionBar(history, event.lastEventId, message.author, actions));
    article.append(avatar, body);
    history.querySelector('.empty')?.remove();
    appendDay(history, message.created_at);
    history.append(article);
    if (replyCount) {
      const total = BigInt(replyCount.dataset.replyCount) + 1n;
      replyCount.dataset.replyCount = total.toString();
      replyCount.textContent = `(${numberFormat.format(total)})`;
    }
    lastId = id;
    decorate(article);
    if (follow) {
      history.scrollTop = history.scrollHeight;
      markRead();
    } else {
      banner.hidden = false;
      banner.textContent = (++unread) + ' nova' + (unread === 1 ? '' : 's') + ' ↓';
    }
  });
  return () => {
    stopped = true;
    document.removeEventListener('visibilitychange', markRead);
    stream.close();
    if (active && field?.isConnected) {
      const top = history.getBoundingClientRect().top;
      const anchor = !atEnd() && [...history.querySelectorAll('article')].find(node => node.getBoundingClientRect().bottom > top);
      drafts.set(active, {
        text: field.value, top: atEnd() ? null : history.scrollTop,
        anchor: anchor ? anchor.dataset.id : null, delta: anchor ? anchor.getBoundingClientRect().top - top : 0
      });
    }
  };
}

function mount() {
  const aside = document.querySelector('#sidebar');
  const main = document.querySelector('.conversation');
  // "Mais ferramentas" remembers its state on this device only.
  const tools = aside.querySelector('details[data-remember]');
  try { if (tools && localStorage.getItem(tools.dataset.remember) === '1') tools.open = true; } catch { /* storage blocked */ }
  const toggle = main.querySelector('.drawer-open');
  const close = aside.querySelector('.drawer-close');
  const small = matchMedia('(max-width: 720px)');
  function drawer(show) {
    aside.classList.toggle('expanded', show);
    toggle.setAttribute('aria-expanded', String(show));
    main.inert = show;
    document.querySelector('.skip-link').inert = show;
    if (show) close.focus();
    else if (small.matches) toggle.focus();
  }
  const reset = () => drawer(false);
  small.addEventListener('change', reset);
  toggle.onclick = () => drawer(true);
  close.onclick = reset;
  aside.querySelector('.mobile-jump')?.addEventListener('click', event => {
    event.preventDefault();
    reset();
    main.focus();
  });
  for (const item of aside.querySelectorAll('[data-room]')) {
    const seen = read.get(item.dataset.room);
    if (seen !== undefined && !item.hasAttribute('aria-current') && !item.classList.contains('muted') && BigInt(item.dataset.latest) > seen) {
      item.append(element('small', 'Novas', 'badge'));
    }
  }
  setupChannelFilter(aside);
  const stop = listen();
  return () => {
    document.querySelector('.skip-link').inert = false;
    small.removeEventListener('change', reset);
    stop();
  };
}

if (document.querySelector('.workspace')) {
  let unmount = mount();
  // Close the drawer even if focus has moved to browser chrome.
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') document.querySelector('aside.expanded .drawer-close')?.click();
    // "/" foca a busca de mensagens (fora de campos de texto e sem modificadores). No celular abre o menu antes.
    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && !event.defaultPrevented) {
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      const search = document.querySelector('[data-message-search]');
      if (!search) return;
      event.preventDefault();
      if (!search.offsetParent) document.querySelector('.drawer-open')?.click();
      search.focus();
    }
  });
  let pending;
  function resetScope() {
    pending?.abort();
    unmount();
    drafts.clear();
    read.clear();
    document.querySelector('.conversation')?.replaceChildren();
  }
  document.addEventListener('submit', event => {
    if (!event.defaultPrevented && event.target.matches('form[action="/workspaces/select"], form[action="/invites/accept"]')) {
      // Keep the submitting form connected until the browser has sent the native POST.
      resetScope();
    }
  });
  window.addEventListener('pagehide', resetScope);
  async function navigate(url, push) {
    pending?.abort();
    const controller = pending = new AbortController();
    const current = document.querySelector('.workspace');
    try {
      const response = await fetch(url, { signal: controller.signal, redirect: 'error' });
      if (!response.ok) {
        if ([401,403,404].includes(response.status)) location.replace(url);
        throw new Error();
      }
      const page = new DOMParser().parseFromString(await response.text(), 'text/html');
      const next = page.querySelector('.workspace');
      if (controller.signal.aborted) return;
      if (!next?.dataset.scope || current.dataset.scope !== next.dataset.scope ||
          page.documentElement.dataset.theme !== document.documentElement.dataset.theme) {
        location.replace(url);
        return;
      }
      const offset = current.querySelector('.options').scrollTop;
      const same = new URL(url).pathname === location.pathname;
      unmount();
      current.replaceWith(next);
      document.title = page.title;
      if (push) window.history.pushState({ panel: true }, '', url);
      unmount = mount();
      if (same) next.querySelector('.options').scrollTop = offset;
      if (next.querySelector('#sidebar').offsetWidth) next.querySelector('[data-room][aria-current]')?.scrollIntoView({ block: 'nearest' });
      next.querySelector('main').focus({ preventScroll: true });
    } catch {
      if (controller.signal.aborted) return;
      if (!push) return location.reload();
      current.querySelector('.error')?.remove();
      const notice = current.querySelector('.live-status') ?? current.querySelector('.options');
      notice.prepend(element('span', 'Falha ao abrir. Tente novamente.', 'error'));
    }
  }
  document.addEventListener('click', event => {
    const link = event.target.closest('a[data-switch]');
    if (!link || event.button || event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    void navigate(link.href, true);
  });
  window.addEventListener('popstate', () => {
    if (document.querySelector('.workspace').dataset.scope) void navigate(location.href, false);
  });
}

// Never restore a private panel or stale cursor from the back/forward cache.
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});
