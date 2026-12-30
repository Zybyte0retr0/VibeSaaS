// Fio de uma mensagem da sala: só texto. Nunca busca prévias, nunca transforma texto em link.
const history = document.querySelector('.community-replies');
const status = document.querySelector('.community-status');
const dateFormat = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });

function node(tag, text = '', className = '') {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function hidden(name, value) {
  const input = node('input');
  input.type = 'hidden';
  input.name = name;
  input.value = value;
  return input;
}
function postForm(action, fields) {
  const form = node('form');
  form.method = 'post';
  form.action = action;
  for (const [name, value] of fields) form.append(hidden(name, value));
  return form;
}
// Mesmas ações e mesma ordem da página (community-views.ts).
function actions(reply, base, viewer, role, open) {
  const list = [];
  const own = reply.author_id === viewer;
  const action = `${base}/replies/${reply.id}`;
  if (history.hasAttribute('data-react')) list.push(communityReactMenu(base, 'reply', reply.id));
  if (own && open) {
    const details = node('details', '', 'msg-tools reply-edit');
    const form = postForm(`${action}/edit`, []);
    const label = node('label', 'Resposta');
    const area = node('textarea', reply.body ?? '');
    area.name = 'body';
    area.required = true;
    area.maxLength = 2000;
    area.rows = 3;
    label.append(area);
    form.append(label, node('button', 'Salvar', 'secondary'));
    const panel = node('div', '', 'msg-panel');
    panel.append(form);
    details.append(node('summary', 'Editar'), panel);
    list.push(details);
  }
  if (own || role !== 'member') list.push(communityRemove(`${action}/remove`, 'Remover esta resposta para todos?'));
  if (!own) list.push(...communityReport(base, 'reply', reply.id, reply.author_id, reply.author));
  return actionSheet('actions-reply-' + reply.id, reply.author, list);
}

// Preenche (ou refaz) o conteúdo de uma resposta já presente ou nova.
function fill(article, reply, base, viewer, role, open) {
  const body = article.querySelector('.message');
  body.replaceChildren();
  const time = node('time', dateFormat.format(new Date(reply.created_at)));
  time.dateTime = reply.created_at;
  body.append(node('strong', reply.author), time);
  if (reply.removed) {
    const removed = node('p', '', 'removed');
    removed.append(node('em', 'Resposta removida.'));
    body.append(removed);
  } else {
    body.append(node('p', reply.body));
    if (reply.edited) body.append(node('small', '(editada)', 'edited'));
    body.append(actions(reply, base, viewer, role, open));
  }
  shortTime(article);
}

function setupPresence(stream) {
  const line = document.querySelector('[data-presence]');
  if (!line) return;
  const online = line.querySelector('.presence-online');
  const typing = line.querySelector('.presence-typing');
  const typers = new Map();
  let concealed = false;
  const show = () => { line.hidden = concealed || (!online.textContent && !typing.textContent); };
  const renderTyping = () => {
    const names = [...typers.keys()];
    typing.textContent = !names.length ? '' : names.length === 1 ? names[0] + ' está digitando…'
      : names.length === 2 ? names[0] + ' e ' + names[1] + ' estão digitando…' : 'Várias pessoas estão digitando…';
    show();
  };
  stream.addEventListener('presence', event => {
    const data = JSON.parse(event.data);
    concealed = data.hidden === true;
    if (concealed) { typers.forEach(timer => clearTimeout(timer)); typers.clear(); online.textContent = ''; renderTyping(); return; }
    online.textContent = data.count ? data.count + (data.count === 1 ? ' pessoa online' : ' pessoas online') +
      (data.names.length ? ': ' + data.names.join(', ') : '') : '';
    online.title = online.textContent;
    show();
  });
  stream.addEventListener('typing', event => {
    if (concealed) return;
    const name = String(JSON.parse(event.data).name ?? '');
    if (!name) return;
    clearTimeout(typers.get(name));
    typers.set(name, setTimeout(() => { typers.delete(name); renderTyping(); }, 6000));
    renderTyping();
  });
  stream.addEventListener('message', event => {
    try {
      const name = JSON.parse(event.data).author;
      if (typers.has(name)) { clearTimeout(typers.get(name)); typers.delete(name); renderTyping(); }
    } catch { /* quadro inválido é ignorado */ }
  });
  const field = document.querySelector('.composer textarea');
  const url = history.dataset.typing;
  if (!field || !url) return;
  let lastSent = 0;
  field.addEventListener('input', () => {
    const now = Date.now();
    if (concealed || !field.value.trim() || now - lastSent < 3000) return;
    lastSent = now;
    fetch(url, { method: 'POST', body: new URLSearchParams(), credentials: 'same-origin', keepalive: true }).catch(() => {});
  });
}

// Só a hora, agrupamento e painéis, como nos canais; vale também para a mensagem original e as páginas antigas.
if (history) {
  document.querySelectorAll('.thread-root article').forEach(shortTime);
  history.querySelectorAll(':scope > article').forEach(tidyArticle);
  history.addEventListener('older-loaded', event => event.detail.forEach(tidyArticle));
  setupMessagePanels(history);
}

if (history?.dataset.threadEvents) {
  const { base, viewer, role } = history.dataset;
  const open = history.dataset.open === '1';
  openAt(history);
  // Alterações que chegam enquanto uma página antiga carrega são repetidas depois que ela entra.
  const early = [];
  history.addEventListener('older-loaded', () => early.splice(0).forEach(change => update(change)));
  history.addEventListener('older-failed', () => { early.length = 0; });
  let lastId = BigInt(new URL(history.dataset.threadEvents, location.href).searchParams.get('after'));
  const stream = new LiveSource(history.dataset.threadEvents);
  let stopped = false;
  setupPresence(stream);
  stream.addEventListener('message', event => {
    if (stopped) return;
    const id = BigInt(event.lastEventId);
    if (id <= lastId) return;
    lastId = id;
    const reply = JSON.parse(event.data);
    history.querySelector('.empty')?.remove();
    const follow = history.scrollHeight - history.clientHeight - history.scrollTop < 48;
    const article = node('article');
    article.id = 'r-' + reply.id;
    article.dataset.id = reply.id;
    article.dataset.group = reply.group;
    article.dataset.authorId = reply.author_id;
    const avatar = node('span', Array.from(reply.author)[0]?.toUpperCase() ?? '', 'avatar');
    avatar.setAttribute('aria-hidden', 'true');
    window.talkbytePhoto?.(avatar, reply.author_id, reply.photo);
    article.append(avatar, node('div', '', 'message'));
    fill(article, reply, base, viewer, role, open);
    appendDay(history, reply.created_at);
    history.append(article);
    groupArticle(article);
    if (follow) history.scrollTop = history.scrollHeight;
  });
  // Edição e remoção: o texto novo vem no evento; o cursor composto do servidor garante ordem e ausência de repetição perdida.
  stream.addEventListener('updated', event => {
    const change = JSON.parse(event.data);
    if (history.dataset.loading) early.push(change);
    update(change);
  });
  function update(change) {
    const article = history.querySelector(`article[data-id="${CSS.escape(String(change.id))}"]`);
    if (!article) return;
    const reply = { id: change.id, body: change.body, edited: change.edited, removed: change.removed,
      author_id: article.dataset.authorId ?? '', author: article.querySelector('.message strong')?.textContent ?? '',
      created_at: article.querySelector('time')?.dateTime };
    fill(article, reply, base, viewer, role, open);
  }
  stream.addEventListener('reactions', event => {
    try { history.dispatchEvent(new CustomEvent('community-reactions', { detail: JSON.parse(event.data) })); } catch { /* quadro inválido é ignorado */ }
  });
  const revoke = () => {
    if (stopped) return;
    stopped = true;
    stream.close();
    history.replaceChildren();
    document.querySelector('[data-presence]')?.setAttribute('hidden', '');
    document.querySelector('#composer')?.remove();
    status.textContent = 'O acesso a esta comunidade mudou. Recarregando…';
    setTimeout(() => location.reload(), 1200);
  };
  stream.addEventListener('revoked', revoke);
  stream.addEventListener('error', () => {
    if (stream.readyState === EventSource.CLOSED) revoke();
    else status.textContent = 'Reconectando…';
  });
  stream.addEventListener('open', () => { status.textContent = ''; });
}

// Gaveta móvel da barra lateral, igual à da sala.
const aside = document.querySelector('#sidebar');
const main = document.querySelector('.conversation');
if (aside && main) {
  const tools = aside.querySelector('details[data-remember]');
  try { if (tools && localStorage.getItem(tools.dataset.remember) === '1') tools.open = true; } catch { /* storage blocked */ }
  const toggle = main.querySelector('.drawer-open');
  const close = aside.querySelector('.drawer-close');
  const small = matchMedia('(max-width: 720px)');
  const drawer = show => {
    aside.classList.toggle('expanded', show);
    toggle.setAttribute('aria-expanded', String(show));
    main.inert = show;
    document.querySelector('.skip-link').inert = show;
    if (show) close.focus();
    else if (small.matches) toggle.focus();
  };
  small.addEventListener('change', () => drawer(false));
  toggle.onclick = () => drawer(true);
  close.onclick = () => drawer(false);
  aside.querySelector('.mobile-jump')?.addEventListener('click', event => {
    event.preventDefault();
    drawer(false);
    main.focus();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && aside.classList.contains('expanded')) drawer(false);
  });
}
