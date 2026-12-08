const history = document.querySelector('[data-events]');
const status = document.querySelector('.live-status');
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
stream.addEventListener('error', () => { status.textContent = 'Reconectando ao canal…'; });
stream.addEventListener('revoked', () => {
  stream.close();
  history.replaceChildren();
  document.querySelector('#composer')?.remove();
  status.textContent = 'O acesso a este canal terminou.';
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
  article.append(avatar, body);
  history.querySelector('.empty')?.remove();
  history.append(article);
  lastId = id;
});
