// Avisos, busca, listas de pessoas e bloqueados do Feed. Todo texto de conta passa por escapeHtml.
import { avatar, escapeHtml, page } from './views.ts';
import { blockForm, header, postArticle, status } from './post-views.ts';
import { kindLabels, postKinds, postTopics, topicLabels, type PostItem } from './posts.ts';
import type { NoticeItem } from './feed-notices.ts';
import type { FoundPerson, Person } from './feed-people.ts';
import { maxTermLength, minTermLength } from './message-search.ts';

const e = escapeHtml;
const dates = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });

const shell = (title: string, moderator: boolean, current: string, content: string) =>
  page(title, `<main id="main-content" class="access-panel posts-page" tabindex="-1">
    ${header(moderator, current)}
    ${content}
  </main>`, '/posts-live.js');

const pager = (href: string | null, label: string) => href ? `<nav class="pager" aria-label="Páginas"><a rel="next" href="${e(href)}">${label}</a></nav>` : '';

function sentence(item: NoticeItem) {
  switch (item.kind) {
    case 'comment': return 'comentou na sua publicação';
    case 'reply': return 'respondeu ao seu comentário';
    case 'like': return 'curtiu sua publicação';
    case 'reaction': return 'reagiu à sua publicação';
    case 'follow': return 'começou a seguir você';
    default: return item.comment_id ? 'mencionou você em um comentário' : 'mencionou você em uma publicação';
  }
}

export function noticesPage(moderator: boolean, result: { items: NoticeItem[]; next: string | null }) {
  const read = (which: string, label: string) => `<form method="post" action="/posts/notifications/read"><input type="hidden" name="id" value="${which}"><button class="secondary">${label}</button></form>`;
  const card = (item: NoticeItem) => {
    const target = item.post_id ? `<a href="/posts/${item.post_id}${item.comment_id ? '#comentarios' : ''}">Abrir publicação</a>`
      : item.username ? `<a href="/posts/u/${e(item.username)}">Ver perfil</a>` : '';
    return `<li class="${item.unread ? 'unread-card' : ''}" data-notice="${item.id}">
      <p><strong>${e(item.actor)}</strong> ${sentence(item)}.</p>
      <small><time datetime="${item.created_at.toISOString()}">${dates.format(item.created_at)}</time> · ${item.unread ? 'Não lido' : 'Lido'}</small>
      <div class="post-tools">${target}${item.unread ? read(item.id, 'Marcar como lido') : ''}</div></li>`;
  };
  return shell('Avisos', moderator, '/posts/notifications', `<h1>Avisos</h1>
    <p><a href="/settings/notifications">Escolher o que avisar</a></p>
    ${result.items.some(item => item.unread) ? read('all', 'Marcar todos como lidos') : ''}
    ${result.items.length ? `<ul class="community-list notice-inbox" aria-label="Avisos do Feed">${result.items.map(card).join('')}</ul>` : '<p class="empty-state">Nenhum aviso por aqui.</p>'}
    ${pager(result.next && `/posts/notifications?before=${result.next}`, 'Avisos mais antigos')}`);
}

const person = (item: Person, extra = '') => `<li><div class="post-head">${avatar(item.name, item.account_id)}<div><strong>${item.username
  ? `<a href="/posts/u/${e(item.username)}">${e(item.name)}</a>` : e(item.name)}</strong>${item.username ? `<small>@${e(item.username)}</small>` : ''}</div></div>${extra}</li>`;

export function connectionsPage(moderator: boolean, profile: { username: string; name: string; is_self: boolean }, side: 'followers' | 'following',
  result: { items: Person[]; next: string | null }) {
  const base = `/posts/u/${profile.username}`;
  const title = side === 'followers' ? `Quem segue ${profile.name}` : `Quem ${profile.name} segue`;
  return shell(title, moderator, '', `<h1>${e(title)}</h1>
    <p class="people-links"><a href="${e(base)}">Voltar ao perfil</a> <a href="${e(base)}/${side === 'followers' ? 'following' : 'followers'}">${side === 'followers' ? 'Ver seguindo' : 'Ver seguidores'}</a></p>
    ${profile.is_self ? '' : '<p class="feed-info">Só aparecem pessoas que escolheram aparecer nas listas.</p>'}
    ${result.items.length ? `<ul class="community-list">${result.items.map(item => person(item)).join('')}</ul>` : '<p class="empty-state">Ninguém por aqui.</p>'}
    ${pager(result.next && `${base}/${side}?before=${result.next}`, 'Mais pessoas')}`);
}

export function blockedPage(moderator: boolean, blocked: Person[], message = '') {
  return shell('Pessoas bloqueadas', moderator, '/posts/people', `<h1>Pessoas bloqueadas</h1>
    <p><a href="/posts/people">Voltar a Pessoas</a></p>
    ${status(message)}
    <p class="feed-info">No Feed, nenhum dos dois vê o outro. O mesmo bloqueio também esconde essas pessoas de você nas Comunidades.</p>
    ${blocked.length ? `<ul class="community-list">${blocked.map(item => person({ ...item, username: null }, `<form method="post" action="/posts/block">
      <input type="hidden" name="account" value="${item.account_id}"><input type="hidden" name="action" value="unblock">
      <button class="secondary">Desbloquear</button></form>`)).join('')}</ul>` : '<p class="empty-state">Você não bloqueou ninguém.</p>'}`);
}

type Query = { type: 'posts' | 'people'; q: string; topic: string; kind: string };
type Result = { type: 'people'; items: FoundPerson[]; next: string | null } | { type: 'posts'; items: PostItem[]; next: string | null };

export function feedSearchPage(viewer: string, moderator: boolean, query: Query, result: Result | null, message = '', links = true) {
  const options = (values: readonly string[], selected: string, labels: Record<string, string>) => '<option value="">Todos</option>' +
    values.filter(Boolean).map(value => `<option value="${value}"${value === selected ? ' selected' : ''}>${e(labels[value])}</option>`).join('');
  const address = (changes: Record<string, string>) => '/posts/search?' + new URLSearchParams(
    Object.entries({ ...query, ...changes }).filter(([, value]) => value));
  const tab = (type: Query['type'], label: string) => `<a href="${e(address({ type, topic: '', kind: '' }))}"${type === query.type ? ' aria-current="page"' : ''}>${label}</a>`;
  const found = !result ? '' : !result.items.length ? '<p class="empty-state" role="status">Nada encontrado.</p>'
    : result.type === 'people'
      ? `<ul class="community-list" aria-label="Pessoas encontradas">${result.items.map(item => person(item,
        `${item.headline ? `<p>${e(item.headline)}</p>` : ''}${blockForm(item.account_id, item.name, '/posts/blocked')}`)).join('')}</ul>`
      : `<section class="post-list" aria-label="Publicações encontradas">${result.items.map(item => postArticle(item, viewer, moderator, false, links)).join('')}</section>`;
  return shell('Buscar no Feed', moderator, '/posts/search', `<h1>Buscar no Feed</h1>
    <nav class="post-tabs" aria-label="O que buscar">${tab('posts', 'Publicações')}${tab('people', 'Pessoas')}</nav>
    ${status(message, true)}
    <form method="get" action="/posts/search" class="post-compose" role="search">
      <input type="hidden" name="type" value="${query.type}">
      <label class="wide">${query.type === 'people' ? 'Usuário, nome ou código' : 'Texto ou código'}<input type="search" name="q" value="${e(query.q)}" maxlength="${maxTermLength}" autocomplete="off"></label>
      ${query.type === 'posts' ? `<div class="field"><label for="search-topic">Tópico</label><select id="search-topic" name="topic">${options(postTopics, query.topic, topicLabels)}</select></div>
      <div class="field"><label for="search-kind">Tipo</label><select id="search-kind" name="kind">${options(postKinds, query.kind, kindLabels)}</select></div>` : ''}
      <button>Buscar</button>
      <small>De ${minTermLength} a ${maxTermLength} caracteres.${query.type === 'people' ? ' Por parte do nome, só quem escolheu aparecer; pelo usuário ou código exato, quem permitiu ser encontrado.' : ''}</small>
    </form>
    ${found}
    ${pager(result?.next ? address({ before: result.next }) : null, 'Mais resultados')}`);
}
