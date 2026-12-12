const history = document.querySelector('[data-events]');
const status = document.querySelector('.live-status');
const replyCount = history.querySelector('[data-reply-count]');
const numberFormat = new Intl.NumberFormat('pt-BR');
const stream = new EventSource(history.dataset.events);
const dateFormat = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo'
});
let lastId = BigInt(new URL(history.dataset.events, location.href).searchParams.get('after'));

function element(tag, content, className = '') {
  const node = document.createElement(tag);
  node.textContent = content;
  if (className) node.className = className;
  return node;
}

stream.addEventListener('open', () => { status.textContent = ''; });
stream.addEventListener('error', () => { status.textContent = 'Reconectando…'; });
stream.addEventListener('revoked', () => {
  stream.close();
  history.replaceChildren();
  document.querySelector('#composer')?.remove();
  status.textContent = 'O acesso a esta conversa terminou.';
});
stream.addEventListener('message', event => {
  const id = BigInt(event.lastEventId);
  if (id <= lastId) return;
  const message = JSON.parse(event.data);
  const article = element('article', '');
  const avatar = element('div', Array.from(message.author)[0]?.toUpperCase() ?? '', 'avatar');
  avatar.setAttribute('aria-hidden', 'true');
  const body = element('div', '', 'message');
  const time = element('time', dateFormat.format(new Date(message.created_at)));
  time.dateTime = message.created_at;
  body.append(element('strong', message.author), time, element('p', message.body));
  if (history.dataset.threadBase) {
    const threadUrl = new URL(history.dataset.threadBase, location.href);
    threadUrl.searchParams.set('message', event.lastEventId);
    const thread = element('a', 'Abrir thread');
    thread.href = threadUrl.href;
    body.append(thread);
  }
  article.append(avatar, body);
  history.querySelector('.empty')?.remove();
  history.append(article);
  if (replyCount) {
    const total = BigInt(replyCount.dataset.replyCount) + 1n;
    replyCount.dataset.replyCount = total.toString();
    replyCount.textContent = `(${numberFormat.format(total)})`;
  }
  lastId = id;
});
