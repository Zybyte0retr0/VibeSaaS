// Community room: text only. Never fetch previews, never turn text into links.
const history = document.querySelector('.community-history');
const status = document.querySelector('.community-status');
const dateFormat = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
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
function tools(message, base, viewer, role) {
  const box = node('div', '', 'message-tools');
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

if (history?.dataset.communityEvents) {
  const { base, viewer, role } = history.dataset;
  history.scrollTop = history.scrollHeight;
  let lastId = BigInt(new URL(history.dataset.communityEvents, location.href).searchParams.get('after'));
  const stream = new EventSource(history.dataset.communityEvents);
  let stopped = false;
  stream.addEventListener('message', event => {
    if (stopped) return;
    const id = BigInt(event.lastEventId);
    if (id <= lastId) return;
    lastId = id;
    const message = JSON.parse(event.data);
    history.querySelector('.empty')?.remove();
    const follow = history.scrollHeight - history.clientHeight - history.scrollTop < 48;
    const article = node('article');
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
    history.append(article);
    if (follow) history.scrollTop = history.scrollHeight;
  });
  stream.addEventListener('removed', event => {
    const { id } = JSON.parse(event.data);
    const article = history.querySelector(`article[data-id="${CSS.escape(String(id))}"]`);
    if (!article) return;
    article.querySelector('.message-tools')?.remove();
    const text = article.querySelector('.message p');
    const removed = node('p', '', 'removed');
    removed.append(node('em', 'Mensagem removida.'));
    text?.replaceWith(removed);
  });
  const revoke = () => {
    if (stopped) return;
    stopped = true;
    stream.close();
    history.replaceChildren();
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
