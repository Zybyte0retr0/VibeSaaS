import { avatar, brand, escapeHtml, page } from './views.ts';
import {
  languageLabels, postLanguages, postTopics, reportReasons, topicLabels,
  type CommentItem, type moderationQueue, type PostItem, type Tab
} from './posts.ts';
import type { ProfileReportItem } from './profile-reports.ts';
import type { AppealItem } from './profile-appeals.ts';

const e = escapeHtml;
const dateFormatter = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });
const tabs: [Tab, string][] = [['seguindo', 'Seguindo'], ['topicos', 'Tópicos'], ['recentes', 'Recentes']];

export function header(moderator: boolean, current = '/posts') {
  const link = (href: string, label: string) => `<a href="${href}"${href === current ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<header class="feed-title">${brand}<nav aria-label="Feed">
    ${link('/posts', 'Feed')}${link('/posts/saved', 'Salvos')}${link('/posts/people', 'Pessoas')}${link('/posts/profile', 'Meu perfil')}
    ${moderator ? link('/posts/moderation', 'Moderação') : ''}${link('/feed', 'Leitor RSS')}${link('/', 'Voltar ao workspace')}</nav></header>`;
}

export function status(text?: string, error = false) {
  return text ? `<p class="${error ? 'error' : 'notice'}" role="${error ? 'alert' : 'status'}">${e(text)}</p>` : '';
}

const reasonOptions = () => Object.entries(reportReasons).map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
const topicOptions = (selected = '') => postTopics.map(topic =>
  `<option value="${topic}"${topic === selected ? ' selected' : ''}>${e(topicLabels[topic])}</option>`).join('');

// O código vai escapado dentro de <pre><code>: nenhum realce injeta HTML.
function codeBlock(item: PostItem) {
  return item.code ? `<figure class="post-code"><figcaption>${e(languageLabels[item.code_language ?? 'text'] ?? 'Texto')}</figcaption>
    <pre tabindex="0" aria-label="Bloco de código"><code>${e(item.code)}</code></pre></figure>` : '';
}

export function postArticle(item: PostItem, viewer: string, moderator: boolean, detail: boolean) {
  const own = item.author_id === viewer;
  const act = (path: string, label: string, pressed?: boolean, danger = false) =>
    `<form method="post" action="/posts/${item.id}/${path}"><button class="secondary${danger ? ' danger' : ''}"${pressed === undefined ? '' : ` aria-pressed="${pressed}"`}>${label}</button></form>`;
  return `<article class="post-card" data-post="${item.id}" aria-labelledby="post-${item.id}-author">
    <div class="post-head">${avatar(item.author)}<div><strong id="post-${item.id}-author">${item.author_username ? `<a href="/posts/u/${e(item.author_username)}">${e(item.author)}</a>` : e(item.author)}</strong>
      <small><time datetime="${item.created_at.toISOString()}">${dateFormatter.format(item.created_at)}</time> · ${e(topicLabels[item.topic] ?? item.topic)}</small></div></div>
    <p class="post-body">${e(item.body)}</p>
    ${codeBlock(item)}
    <div class="post-tools">
      ${act(item.liked ? 'unlike' : 'like', `${item.liked ? 'Descurtir' : 'Curtir'} (${item.likes})`, item.liked)}
      <a class="secondary" href="/posts/${item.id}#comentarios">Comentários (${item.comments})</a>
      ${act(item.saved ? 'unsave' : 'save', item.saved ? 'Remover dos salvos' : 'Salvar', item.saved)}
      ${own ? '' : `<form method="post" action="/posts/follow"><input type="hidden" name="account" value="${item.author_id}">
        <input type="hidden" name="action" value="${item.following ? 'unfollow' : 'follow'}"><input type="hidden" name="back" value="${detail ? `/posts/${item.id}` : '/posts'}">
        <button class="secondary">${item.following ? 'Deixar de seguir' : 'Seguir'}</button></form>`}
      ${own || moderator ? act('remove', 'Apagar', undefined, true) : ''}
    </div>
    ${own ? '' : `<details class="post-report"><summary>Denunciar</summary><form method="post" action="/posts/${item.id}/report">
      <label for="reason-${item.id}">Motivo</label><select id="reason-${item.id}" name="reason">${reasonOptions()}</select><button class="secondary">Enviar denúncia</button></form></details>`}
  </article>`;
}

export function feedPage(viewer: string, moderator: boolean, tab: Tab, topic: string, result: { items: PostItem[]; next: string | null },
  suspendedUntil: Date | null, message = '', error = false, composer = { topic: '', body: '', language: '', code: '' }) {
  const title = tab === 'salvos' ? 'Salvos' : 'Feed';
  const query = (extra: Record<string, string>) => '/posts?' + new URLSearchParams(extra).toString();
  const nav = tab === 'salvos' ? '' : `<nav class="post-tabs" aria-label="Abas do Feed">${tabs.map(([key, label]) =>
    `<a href="${e(query({ tab: key }))}"${key === tab ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
  const topics = tab === 'topicos' ? `<nav class="post-topics" aria-label="Tópicos">
    <a href="${e(query({ tab: 'topicos' }))}"${topic ? '' : ' aria-current="page"'}>Todos</a>${postTopics.map(item =>
    `<a href="${e(query({ tab: 'topicos', topic: item }))}"${item === topic ? ' aria-current="page"' : ''}>${e(topicLabels[item])}</a>`).join('')}</nav>` : '';
  const more = result.next ? `<nav class="pager" aria-label="Páginas"><a rel="next" href="${e(tab === 'salvos' ? `/posts/saved?before=${result.next}`
    : query({ tab, ...(topic ? { topic } : {}), before: result.next }))}">Publicações mais antigas</a></nav>` : '';
  const empty = tab === 'seguindo' ? 'Você ainda não segue ninguém, ou quem você segue não publicou.' :
    tab === 'salvos' ? 'Você ainda não salvou publicações. Os salvos são privados.' : 'Nenhuma publicação por aqui.';
  return page(title, `<main id="main-content" class="access-panel posts-page" tabindex="-1">
    ${header(moderator, tab === 'salvos' ? '/posts/saved' : '/posts')}
    <h1>${title}</h1>
    <p class="feed-info">Feed próprio do TalkByte, separado do leitor RSS e do X. Ordem cronológica, sem recomendação.</p>
    ${status(message, error)}
    ${suspendedUntil ? `<p class="error" role="status">Sua conta está suspensa do Feed até ${dateFormatter.format(suspendedUntil)}. Você pode ler e apagar o que publicou.</p>` : ''}
    ${nav}${topics}
    ${tab === 'salvos' || suspendedUntil ? '' : `<form class="post-compose" method="post" action="/posts">
      <h2>Nova publicação</h2>
      <div class="field"><label for="post-topic">Tópico</label><select id="post-topic" name="topic" required>${topicOptions(composer.topic)}</select></div>
      <label class="wide">Texto<textarea name="body" required maxlength="2000" rows="3">${e(composer.body)}</textarea></label>
      <details class="wide"${composer.code ? ' open' : ''}><summary>Adicionar bloco de código</summary>
        <div class="field"><label for="post-language">Linguagem</label><select id="post-language" name="language">${postLanguages.map(item =>
    `<option value="${item}"${item === composer.language ? ' selected' : ''}>${e(languageLabels[item])}</option>`).join('')}</select></div>
        <label>Código<textarea name="code" maxlength="8000" rows="6" spellcheck="false" class="mono">${e(composer.code)}</textarea></label>
      </details>
      <button>Publicar</button>
    </form>`}
    ${result.items.length ? `<section class="post-list" aria-label="Publicações">${result.items.map(item => postArticle(item, viewer, moderator, false)).join('')}</section>`
      : `<p class="empty-state">${empty}</p>`}
    ${more}
  </main>`);
}

export function postPage(viewer: string, moderator: boolean, post: PostItem, comments: CommentItem[], suspendedUntil: Date | null, message = '', error = false) {
  const roots = comments.filter(item => !item.parent_id);
  const replies = (id: string) => comments.filter(item => item.parent_id === id);
  const remove = (item: CommentItem) => item.author_id === viewer || moderator ? `<form method="post" action="/posts/comments/${item.id}/remove"><button class="secondary danger">Apagar</button></form>` : '';
  const comment = (item: CommentItem, root: boolean): string => `<li data-comment="${item.id}"><div class="post-head">${avatar(item.author)}
    <div><strong>${e(item.author)}</strong> <small><time datetime="${item.created_at.toISOString()}">${dateFormatter.format(item.created_at)}</time></small></div></div>
    ${item.removed ? '<p class="removed"><em>Comentário removido.</em></p>' : `<p class="post-body">${e(item.body ?? '')}</p>`}
    ${item.removed ? '' : remove(item)}
    ${root && !item.removed && !suspendedUntil ? `<details><summary>Responder</summary><form method="post" action="/posts/${post.id}/comments">
      <input type="hidden" name="parent" value="${item.id}"><label>Resposta<textarea name="body" required maxlength="2000" rows="2"></textarea></label>
      <button class="secondary">Responder</button></form></details>` : ''}
    ${root && replies(item.id).length ? `<ul class="post-replies">${replies(item.id).map(reply => comment(reply, false)).join('')}</ul>` : ''}</li>`;
  return page('Publicação', `<main id="main-content" class="access-panel posts-page" tabindex="-1">
    ${header(moderator)}
    <h1>Publicação</h1>
    <p><a href="/posts">Voltar ao Feed</a></p>
    ${status(message, error)}
    ${postArticle(post, viewer, moderator, true)}
    <section id="comentarios" aria-labelledby="comments-title"><h2 id="comments-title">Comentários</h2>
      ${roots.length ? `<ul class="post-comments">${roots.map(item => comment(item, true)).join('')}</ul>` : '<p>Nenhum comentário ainda.</p>'}
      ${suspendedUntil ? '' : `<form method="post" action="/posts/${post.id}/comments" class="post-compose">
        <label class="wide">Novo comentário<textarea name="body" required maxlength="2000" rows="3"></textarea></label><button>Comentar</button></form>`}
    </section>
  </main>`);
}

export function peoplePage(moderator: boolean, following: { account_id: string; name: string }[], message = '', error = false) {
  return page('Pessoas', `<main id="main-content" class="access-panel posts-page" tabindex="-1">
    ${header(moderator, '/posts/people')}
    <h1>Pessoas que você segue</h1>
    ${status(message, error)}
    <form method="post" action="/posts/follow" class="post-compose">
      <label>Nome de usuário ou código de 11 caracteres<input name="who" required maxlength="40" autocomplete="off"></label>
      <input type="hidden" name="action" value="follow"><button>Seguir</button>
      <small>Só perfis que permitiram ser encontrados aparecem aqui.</small>
    </form>
    ${following.length ? `<ul class="community-list">${following.map(item => `<li><strong>${e(item.name)}</strong>
      <form method="post" action="/posts/follow"><input type="hidden" name="account" value="${item.account_id}">
        <input type="hidden" name="action" value="unfollow"><input type="hidden" name="back" value="/posts/people"><button class="secondary">Deixar de seguir</button></form></li>`).join('')}</ul>`
      : '<p>Você não segue ninguém.</p>'}
  </main>`);
}

export function postModerationPage(queue: NonNullable<Awaited<ReturnType<typeof moderationQueue>>>, message = '', error = false, profiles: ProfileReportItem[] = [], appeals: AppealItem[] = []) {
  const labels: Record<string, string> = { dismiss: 'arquivou denúncia contra', remove: 'removeu publicação de', suspend: 'suspendeu do Feed',
    'remove-comment': 'removeu comentário de', 'remove-own': 'apagou a própria publicação', 'remove-comment-own': 'apagou o próprio comentário',
    'profile-dismiss': 'arquivou denúncia de perfil de', 'profile-clear': 'limpou o perfil de', 'profile-suspend': 'limpou o perfil e suspendeu do Feed',
    'profile-appeal-uphold': 'manteve a decisão sobre o perfil de', 'profile-appeal-accept': 'aceitou o recurso de perfil de' };
  return page('Moderação do Feed', `<main id="main-content" class="access-panel posts-page moderation" tabindex="-1">
    ${header(true, '/posts/moderation')}
    <h1>Moderação do Feed</h1>
    ${status(message, error)}
    <section aria-labelledby="open-reports"><h2 id="open-reports">Denúncias abertas</h2>
      <p><small>Quem denunciou não é exibido. Casos contra você não aparecem aqui.</small></p>
      ${queue.reports.length ? `<ul>${queue.reports.map(item => `<li><div><strong>${e(item.target)}</strong> · ${reportReasons[item.reason]}
        <blockquote>${item.excerpt === null ? '<em>Publicação já removida.</em>' : e(item.excerpt)}</blockquote></div>
        <form method="post" action="/posts/moderation/${item.id}"><label for="decision-${item.id}">Decisão</label><select id="decision-${item.id}" name="decision">
          <option value="dismiss">Arquivar</option><option value="remove">Ocultar a publicação</option><option value="suspend">Ocultar e suspender do Feed</option></select>
          <label>Horas de suspensão<input name="hours" type="number" min="1" max="8760" value="24" required></label>
          <button class="secondary">Decidir</button></form></li>`).join('')}</ul>` : '<p>Nenhuma denúncia aberta.</p>'}
    </section>
    <section aria-labelledby="open-profiles"><h2 id="open-profiles">Perfis denunciados</h2>
      <p><small>Mostra o título e a bio vistos na denúncia. Limpar apaga título, bio e linguagens; a pessoa pode escrever de novo.</small></p>
      ${profiles.length ? `<ul>${profiles.map(item => `<li><div><strong>${e(item.target)}</strong> (@${e(item.username)}) · ${reportReasons[item.reason]}
        <blockquote>${item.headline_seen ? `<strong>${e(item.headline_seen)}</strong><br>` : ''}${item.bio_seen ? e(item.bio_seen) : '<em>Sem bio.</em>'}</blockquote></div>
        <form method="post" action="/posts/moderation/profile/${item.id}"><label for="profile-decision-${item.id}">Decisão</label><select id="profile-decision-${item.id}" name="decision">
          <option value="dismiss">Arquivar</option><option value="clear">Limpar o perfil</option><option value="suspend">Limpar e suspender do Feed</option></select>
          <label>Horas de suspensão<input name="hours" type="number" min="1" max="8760" value="24" required></label>
          <button class="secondary">Decidir</button></form></li>`).join('')}</ul>` : '<p>Nenhum perfil denunciado.</p>'}
    </section>
    <section aria-labelledby="open-appeals"><h2 id="open-appeals">Recursos de perfis</h2>
      <p><small>Aceitar devolve o título e a bio se a pessoa ainda não escreveu outros e levanta a suspensão criada por aquele aviso. Recursos sobre você não aparecem aqui.</small></p>
      ${appeals.length ? `<ul>${appeals.map(item => `<li><div><strong>${e(item.name)}</strong> (@${e(item.username)}) · ${reportReasons[item.reason]}${item.decision === 'suspend' ? ' · suspensão' : ''}
        <blockquote><small>Texto removido</small><br>${item.headline_before ? `<strong>${e(item.headline_before)}</strong><br>` : ''}${item.bio_before ? e(item.bio_before) : '<em>Sem bio.</em>'}</blockquote>
        <blockquote><small>Recurso</small><br>${e(item.appeal_text)}</blockquote></div>
        <form method="post" action="/posts/moderation/appeal/${item.id}"><label for="appeal-decision-${item.id}">Decisão</label><select id="appeal-decision-${item.id}" name="decision">
          <option value="uphold">Manter a decisão</option><option value="accept">Aceitar o recurso</option></select>
          <button class="secondary">Decidir</button></form></li>`).join('')}</ul>` : '<p>Nenhum recurso aberto.</p>'}
    </section>
    <section aria-labelledby="post-history"><h2 id="post-history">Histórico</h2>
      ${queue.actions.length ? `<ol>${queue.actions.map(item => `<li><time datetime="${item.created_at.toISOString()}">${dateFormatter.format(item.created_at)}</time>
        ${e(item.actor ?? 'Conta removida')} ${labels[item.action] ?? e(item.action)} ${e(item.target ?? '')} ${e(item.detail)}</li>`).join('')}</ol>` : '<p>Sem registros.</p>'}
    </section>
  </main>`);
}
