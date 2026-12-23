// Community room: text only. Never fetch previews, never turn text into links.
const history = document.querySelector('.community-history');
const status = document.querySelector('.community-status');
const dateFormat = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });
const reasons = [['spam', 'Spam'], ['abuse', 'Abuso'], ['harassment', 'Assédio'], ['illegal', 'Conteúdo ilegal'], ['other', 'Outro']];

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
function postForm(action, fields, label, confirm) {
  const form = node('form');
  form.method = 'post';
  form.action = action;
  if (confirm) form.dataset.confirm = confirm;
  for (const [name, value] of fields) form.append(hidden(name, value));
  return form;
}
const roomId = () => history?.dataset.communityEvents?.match(/\/rooms\/([0-9a-f-]{36})\//)?.[1] ?? '';
function replyLabel(total) { return total ? total + (total === 1 ? ' resposta' : ' respostas') : 'Responder'; }
function threadLink(base, id, total) {
  const link = node('a', replyLabel(total), 'thread-link');
  link.href = `${base}/rooms/${roomId()}/threads/${id}`;
  link.dataset.thread = id;
  link.dataset.total = String(total);
  return link;
}
function pinForm(base, id, pinned) {
  const form = postForm(`${base}/rooms/${roomId()}/pins`, [['message', id], ['pin', pinned ? '0' : '1']]);
  form.className = 'pin-form';
  const button = node('button', pinned ? 'Desafixar' : 'Fixar', 'secondary');
  button.setAttribute('aria-pressed', String(pinned));
  form.append(button);
  return form;
}
function tools(message, base, viewer, role) {
  const box = node('div', '', 'message-tools');
  box.append(threadLink(base, message.id, 0));
  if (role !== 'member') box.append(pinForm(base, message.id, false));
  const own = message.author_id === viewer;
  if (own || role !== 'member') {
    const form = postForm(`${base}/messages/${message.id}/remove`, [], '', 'Remover esta mensagem para todos?');
    form.append(node('button', 'Remover', 'secondary'));
    box.append(form);
  }
  if (!own) {
    const details = node('details');
    details.append(node('summary', 'Denunciar'));
    const report = postForm(`${base}/reports`, [['message', message.id]]);
    const label = node('label', 'Motivo');
    const select = node('select');
    select.name = 'reason';
    for (const [value, text] of reasons) {
      const option = node('option', text);
      option.value = value;
      select.append(option);
    }
    label.append(select);
    report.append(label, node('button', 'Enviar denúncia', 'secondary'));
    details.append(report);
    const block = postForm('/community-blocks', [['account', message.author_id], ['action', 'block'], ['back', base]], '',
      `Bloquear ${message.author}? Você deixará de ver as mensagens dessa pessoa.`);
    block.append(node('button', 'Bloquear', 'secondary'));
    box.append(details, block);
  }
  return box;
}

// Presença e digitação efêmeras da sala: só eventos do SSE; nada fica no navegador além do estado desta tela.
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

if (history?.dataset.communityEvents) {
  const { base, viewer, role } = history.dataset;
  openAt(history);
  // Eventos que chegam enquanto uma página antiga carrega são repetidos depois que ela entra.
  const early = [];
  const track = (name, apply) => stream.addEventListener(name, event => {
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    if (history.dataset.loading) early.push(() => apply(data));
    apply(data);
  });
  history.addEventListener('older-loaded', () => early.splice(0).forEach(run => run()));
  history.addEventListener('older-failed', () => { early.length = 0; });
  let lastId = BigInt(new URL(history.dataset.communityEvents, location.href).searchParams.get('after'));
  const stream = new LiveSource(history.dataset.communityEvents);
  let stopped = false;
  setupPresence(stream);
  stream.addEventListener('message', event => {
    if (stopped) return;
    const id = BigInt(event.lastEventId);
    if (id <= lastId) return;
    lastId = id;
    const message = JSON.parse(event.data);
    history.querySelector('.empty')?.remove();
    const follow = history.scrollHeight - history.clientHeight - history.scrollTop < 48;
    const article = node('article');
    article.id = 'm-' + message.id;
    article.dataset.id = message.id;
    article.dataset.group = message.group;
    const avatar = node('span', Array.from(message.author)[0]?.toUpperCase() ?? '', 'avatar');
    avatar.setAttribute('aria-hidden', 'true');
    const body = node('div', '', 'message');
    const time = node('time', dateFormat.format(new Date(message.created_at)));
    time.dateTime = message.created_at;
    body.append(node('strong', message.author), time);
    if (message.removed) {
      const removed = node('p', '', 'removed');
      removed.append(node('em', 'Mensagem removida.'));
      body.append(removed);
    } else {
      body.append(node('p', message.body), tools(message, base, viewer, role));
    }
    article.append(avatar, body);
    appendDay(history, message.created_at);
    history.append(article);
    if (follow) history.scrollTop = history.scrollHeight;
  });
  // Contagem de respostas ao vivo: só o número; o texto do fio mora na página do fio.
  track('replies', ({ id, total }) => {
    const link = history.querySelector(`.thread-link[data-thread="${CSS.escape(String(id))}"]`);
    if (!link || !Number.isInteger(total)) return;
    link.dataset.total = String(total);
    link.textContent = replyLabel(total);
  });
  // Fixadas: a lista atual inteira (até 5). O servidor decide; aqui só se redesenha o painel e os botões Fixar/Desafixar.
  stream.addEventListener('pins', event => {
    const panel = document.querySelector('[data-pins]');
    const { pins } = JSON.parse(event.data);
    if (!panel || !Array.isArray(pins)) return;
    const list = panel.querySelector('ul');
    const ids = new Set(pins.map(pin => String(pin.id)));
    list.replaceChildren(...pins.slice(0, 5).map(pin => {
      const entry = node('li');
      entry.dataset.pinId = pin.id;
      entry.append(node('strong', pin.author), node('p', pin.body));
      const actions = node('span', '', 'pin-actions');
      const link = node('a', 'Ver na conversa');
      link.href = history.querySelector(`article[data-id="${CSS.escape(String(pin.id))}"]`) ? '#m-' + pin.id
        : `${base}/rooms/${roomId()}?before=${BigInt(pin.id) + 1n}#m-${pin.id}`;
      actions.append(link);
      if (role !== 'member') {
        const form = pinForm(base, pin.id, true);
        form.classList.remove('pin-form');
        actions.append(form);
      }
      entry.append(actions);
      return entry;
    }));
    panel.hidden = !pins.length;
    for (const article of history.querySelectorAll('article[data-id]')) {
      const pinned = ids.has(article.dataset.id);
      article.toggleAttribute('data-pinned', pinned);
      const old = article.querySelector('.pin-form');
      if (old) old.replaceWith(pinForm(base, article.dataset.id, pinned));
    }
  });
  // Reações ao vivo (só contagens): o community-reactions.js desenha a barra.
  stream.addEventListener('reactions', event => {
    try { history.dispatchEvent(new CustomEvent('community-reactions', { detail: JSON.parse(event.data) })); } catch { /* quadro inválido é ignorado */ }
  });
  track('removed', ({ id }) => {
    const pin = document.querySelector(`[data-pins] li[data-pin-id="${CSS.escape(String(id))}"]`);
    if (pin) { pin.remove(); const panel = document.querySelector('[data-pins]'); panel.hidden = !panel.querySelector('li'); }
    const article = history.querySelector(`article[data-id="${CSS.escape(String(id))}"]`);
    if (!article) return;
    const link = article.querySelector('.thread-link');
    article.querySelector('.message-tools')?.remove();
    article.querySelector('.reactions')?.remove();
    const text = article.querySelector('.message p');
    const removed = node('p', '', 'removed');
    removed.append(node('em', 'Mensagem removida.'));
    text?.replaceWith(removed);
    if (link && Number(link.dataset.total) > 0) article.querySelector('.message')?.append(link);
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

// Mobile drawer for the sidebar, same behavior as the workspace: Escape closes and returns focus.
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
