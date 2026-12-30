import { avatar, brand, escapeHtml, page, unreadMarker } from './views.ts';
import { mentionToken, unmentionable } from './mentions.ts';
import {
  kindLabels, languageLabels, postKinds, postLanguages, postReactionCodes, postTopics, reportReasons, topicLabels,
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
    ${link('/posts', 'Feed')}${link('/posts/search', 'Buscar')}<a href="/posts/notifications"${current === '/posts/notifications' ? ' aria-current="page"' : ''}>Avisos ${unreadMarker}</a>${link('/posts/saved', 'Salvos')}${link('/posts/people', 'Pessoas')}${link('/posts/profile', 'Meu perfil')}
    ${moderator ? link('/posts/moderation', 'Moderação') : ''}${link('/feed', 'Fontes')}${link('/', 'Voltar ao workspace')}</nav></header>`;
}

export function status(text?: string, error = false) {
  return text ? `<p class="${error ? 'error' : 'notice'}" role="${error ? 'alert' : 'status'}">${e(text)}</p>` : '';
}

const reasonOptions = () => Object.entries(reportReasons).map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
const topicOptions = (selected = '') => postTopics.map(topic =>
  `<option value="${topic}"${topic === selected ? ' selected' : ''}>${e(topicLabels[topic])}</option>`).join('');

// O código vai escapado dentro de <pre><code>: nenhum realce injeta HTML.
function codeBlock(item: PostItem) {
  if (!item.code) return '';
  const language = languageLabels[item.code_language ?? 'text'] ?? 'Texto';
  return `<figure class="post-code"><figcaption>${e(item.kind === 'erro' ? `Log do erro · ${language}` : language)}</figcaption>
    <pre tabindex="0" aria-label="${item.kind === 'erro' ? 'Log do erro' : 'Bloco de código'}"><code>${e(item.code)}</code></pre></figure>`;
}

// "@usuario" vira link para o perfil. Todo nome bem formado vira link, exista ou não: a tela não revela quem é encontrável.
function mentions(text: string) {
  return text.split(mentionToken).map((part, index) => index % 2
    ? `<a class="mention" href="/posts/u/${e(part.toLowerCase())}">@${e(part)}</a>` : e(part)).join('');
}

// Texto puro, com endereços http(s) e menções virando links; dentro de `código` nada vira link. Cada pedaço é escapado
// separadamente: nada vira marcação.
export function linkify(text: string, links = true) {
  return text.split(unmentionable).map((part, index) => {
    if (index % 2 === 0) return mentions(part);
    if (!links || part.startsWith('`')) return e(part);
    const url = part.replace(/[.,;:!?)\]}]+$/, '');
    return `<a href="${e(url)}" target="_blank" rel="noreferrer noopener nofollow ugc">${e(url)}</a>${e(part.slice(url.length))}`;
  }).join('');
}

export function blockForm(account: string, name: string, back: string) {
  return `<details class="post-report post-block"><summary>Bloquear</summary><form method="post" action="/posts/block">
    <input type="hidden" name="account" value="${account}"><input type="hidden" name="action" value="block"><input type="hidden" name="back" value="${e(back)}">
    <p><small>Vocês deixam de se ver no Feed e de se seguir. Dá para desbloquear em Pessoas.</small></p>
    <button class="secondary danger">Bloquear ${e(name)}</button></form></details>`;
}

export const secretWarning = 'Não cole senhas, tokens, chaves nem dados pessoais: outras contas veem. O TalkByte mascara padrões óbvios no texto, mas não pega tudo e não altera o que aparece no print.';

const image = (item: PostItem) => item.image_id ? `<a class="post-image" href="/posts/images/${item.image_id}" target="_blank" rel="noopener">
  <img src="/posts/images/${item.image_id}" width="${item.image_width}" height="${item.image_height}" alt="Print anexado por ${e(item.author)}" loading="lazy"></a>` : '';

function reactions(item: PostItem) {
  const form = (code: string, glyph: string, label: string, found?: { count: number; mine: boolean }) =>
    `<form class="react-form" method="post" action="/posts/${item.id}/react"${found ? ` data-reaction="${code}"` : ''}><input type="hidden" name="code" value="${code}">
      <button class="reaction" title="${label}"${found ? ` aria-pressed="${found.mine}" aria-label="${label}, ${found.count}"` : ` aria-label="${label}"`}><span aria-hidden="true">${glyph}</span>${found ? `<span class="count">${found.count}</span>` : ''}</button></form>`;
  const used = postReactionCodes.flatMap(entry => {
    const found = item.reactions.find(reaction => reaction.code === entry.code);
    return found ? [form(entry.code, entry.glyph, entry.label, found)] : [];
  });
  return `<div class="reactions" role="group" aria-label="Reações">${used.join('')}
    <details class="react-add"><summary aria-label="Adicionar reação">+ reagir</summary><div class="react-menu">${postReactionCodes.map(entry =>
      form(entry.code, entry.glyph, entry.label)).join('')}</div></details></div>`;
}

const kindOptions = (selected = '') => postKinds.map(kind =>
  `<option value="${kind}"${kind === selected ? ' selected' : ''}>${e(kind ? kindLabels[kind] : 'Publicação')}</option>`).join('');
const languageOptions = (selected = '') => `<option value="">Escolha</option>${postLanguages.map(item =>
  `<option value="${item}"${item === selected ? ' selected' : ''}>${e(languageLabels[item])}</option>`).join('')}`;

export type Composer = { topic: string; body: string; language: string; code: string; kind?: string };

function fields(id: string, value: Composer) {
  return `<div class="field"><label for="${id}-kind">Tipo</label><select id="${id}-kind" name="kind">${kindOptions(value.kind)}</select></div>
    <div class="field"><label for="${id}-topic">Tópico</label><select id="${id}-topic" name="topic" required>${topicOptions(value.topic)}</select></div>
    <label class="wide">Texto<textarea name="body" required maxlength="2000" rows="3">${e(value.body)}</textarea></label>
    <details class="wide"${value.code || value.kind === 'erro' ? ' open' : ''}><summary>Adicionar código ou log de erro</summary>
      <div class="field"><label for="${id}-language">Linguagem</label><select id="${id}-language" name="language">${languageOptions(value.language)}</select></div>
      <label>Código ou log<textarea name="code" maxlength="8000" rows="6" spellcheck="false" class="mono">${e(value.code)}</textarea></label>
    </details>`;
}

export function postArticle(item: PostItem, viewer: string, moderator: boolean, detail: boolean, links = true) {
  const own = item.author_id === viewer;
  const act = (path: string, label: string, pressed?: boolean, danger = false) =>
    `<form method="post" action="/posts/${item.id}/${path}"><button class="secondary${danger ? ' danger' : ''}"${pressed === undefined ? '' : ` aria-pressed="${pressed}"`}>${label}</button></form>`;
  return `<article class="post-card" data-post="${item.id}" aria-labelledby="post-${item.id}-author">
    <div class="post-head">${avatar(item.author, item.author_id)}<div><strong id="post-${item.id}-author">${item.author_username ? `<a href="/posts/u/${e(item.author_username)}">${e(item.author)}</a>` : e(item.author)}</strong>
      <small><a href="/posts/${item.id}"><time datetime="${item.created_at.toISOString()}">${dateFormatter.format(item.created_at)}</time></a> · ${e(topicLabels[item.topic] ?? item.topic)}${item.edited ? ' · editado' : ''}</small></div></div>
    ${item.kind ? `<p class="post-kind post-kind-${e(item.kind)}">${e(kindLabels[item.kind] ?? item.kind)}</p>` : ''}
    <p class="post-body">${linkify(item.body, links)}</p>
    ${codeBlock(item)}
    ${image(item)}
    ${reactions(item)}
    <div class="post-tools">
      ${act(item.liked ? 'unlike' : 'like', `<span>${item.liked ? 'Descurtir' : 'Curtir'} (<span data-count="likes">${item.likes}</span>)</span>`, item.liked)}
      <a class="secondary" href="/posts/${item.id}#comentarios"><span>Comentários (<span data-count="comments">${item.comments}</span>)</span></a>
      ${act(item.saved ? 'unsave' : 'save', item.saved ? 'Remover dos salvos' : 'Salvar', item.saved)}
      ${own ? '' : `<form method="post" action="/posts/follow"><input type="hidden" name="account" value="${item.author_id}">
        <input type="hidden" name="action" value="${item.following ? 'unfollow' : 'follow'}"><input type="hidden" name="back" value="${detail ? `/posts/${item.id}` : '/posts'}">
        <button class="secondary">${item.following ? 'Deixar de seguir' : 'Seguir'}</button></form>`}
      ${own || moderator ? act('remove', 'Apagar', undefined, true) : ''}
    </div>
    ${own && detail ? `<details class="post-edit"><summary>Editar publicação</summary><form class="post-compose" method="post" action="/posts/${item.id}/edit">
      ${fields(`edit-${item.id}`, { topic: item.topic, body: item.body, language: item.code_language ?? '', code: item.code ?? '', kind: item.kind })}
      ${item.image_id ? '<label class="wide check"><input type="checkbox" name="remove_image" value="1"> Remover o print</label>' : ''}
      <button>Salvar edição</button></form></details>` : ''}
    ${own ? '' : `<details class="post-report"><summary>Denunciar</summary><form method="post" action="/posts/${item.id}/report">
      <label for="reason-${item.id}">Motivo</label><select id="reason-${item.id}" name="reason">${reasonOptions()}</select><button class="secondary">Enviar denúncia</button></form></details>`}
    ${own ? '' : blockForm(item.author_id, item.author, '/posts')}
  </article>`;
}

const fresh = '<p class="feed-fresh" role="status" hidden><a href="">Atualizar</a></p>';

// Convite para contas anteriores à opção: nada vem marcado, não bloqueia nada, e a resposta (inclusive "Agora não") fica registrada.
const discoveryInvite = `<section class="discovery-invite" aria-labelledby="invite-title"><h2 id="invite-title">Quer aparecer no Feed?</h2>
  <p>Aparecer na busca por nome, nas listas de seguidores e receber menções. Ativar também permite que encontrem seu perfil pelo usuário ou código. Hoje está desligado; dá para mudar em <a href="/settings/privacy#preferences">Privacidade</a>.</p>
  <div class="post-tools"><form method="post" action="/posts/discovery"><input type="hidden" name="choice" value="on"><button class="secondary">Ativar</button></form>
  <form method="post" action="/posts/discovery"><input type="hidden" name="choice" value="dismiss"><button class="secondary">Agora não</button></form></div></section>`;

export function feedPage(viewer: string, moderator: boolean, tab: Tab, topic: string, result: { items: PostItem[]; next: string | null },
  suspendedUntil: Date | null, message = '', error = false, composer: Composer = { topic: '', body: '', language: '', code: '', kind: '' }, links = true, invite = false) {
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
  // Aviso ao vivo só na primeira página de "Recentes": nas outras abas uma publicação nova poderia nem aparecer.
  const live = tab === 'recentes';
  const newest = result.items.reduce((max, item) => BigInt(item.id) > max ? BigInt(item.id) : max, 0n);
  return page(title, `<main id="main-content" class="access-panel posts-page" tabindex="-1"${live ? ` data-feed-live data-after="${newest}"` : ''}>
    ${header(moderator, tab === 'salvos' ? '/posts/saved' : '/posts')}
    <h1>${title}</h1>
    <p class="feed-info">Rede de devs do TalkByte: visível para quem tem conta neste servidor. Separada de workspaces, comunidades e das Fontes (RSS). Ordem cronológica, sem recomendação.</p>
    ${status(message, error)}
    ${invite ? discoveryInvite : ''}
    ${suspendedUntil ? `<p class="error" role="status">Sua conta está suspensa do Feed até ${dateFormatter.format(suspendedUntil)}. Você pode ler e apagar o que publicou.</p>` : ''}
    ${nav}${topics}
    ${tab === 'salvos' || suspendedUntil ? '' : `<form class="post-compose composer-card" method="post" action="/posts" enctype="multipart/form-data">
      <h2>Nova publicação</h2>
      <p class="secret-warning wide" id="secret-warning">${secretWarning}</p>
      ${fields('post', composer)}
      <label class="wide">Print de tela (PNG, JPEG ou WebP, até 5 MB)<input type="file" name="image" accept="image/png,image/jpeg,image/webp" aria-describedby="secret-warning"></label>
      <button>Publicar</button>
    </form>`}
    ${live ? fresh : ''}
    ${result.items.length ? `<section class="post-list" aria-label="Publicações">${result.items.map(item => postArticle(item, viewer, moderator, false, links)).join('')}</section>`
      : `<p class="empty-state">${empty}</p>`}
    ${more}
  </main>`, '/posts-live.js');
}

export function postPage(viewer: string, moderator: boolean, post: PostItem, comments: CommentItem[], suspendedUntil: Date | null, message = '', error = false, links = true) {
  const roots = comments.filter(item => !item.parent_id);
  const replies = (id: string) => comments.filter(item => item.parent_id === id);
  const remove = (item: CommentItem) => item.author_id === viewer || moderator ? `<form method="post" action="/posts/comments/${item.id}/remove"><button class="secondary danger">Apagar</button></form>` : '';
  const edit = (item: CommentItem) => item.author_id === viewer && !suspendedUntil ? `<details><summary>Editar</summary><form method="post" action="/posts/comments/${item.id}/edit">
    <label>Comentário editado<textarea name="body" required maxlength="2000" rows="2">${e(item.body ?? '')}</textarea></label><button class="secondary">Salvar</button></form></details>` : '';
  const report = (item: CommentItem) => item.author_id === viewer ? '' : `<details class="post-report"><summary>Denunciar</summary><form method="post" action="/posts/comments/${item.id}/report">
    <label for="comment-reason-${item.id}">Motivo</label><select id="comment-reason-${item.id}" name="reason">${reasonOptions()}</select><button class="secondary">Enviar denúncia</button></form></details>`;
  const comment = (item: CommentItem, root: boolean): string => `<li data-comment="${item.id}"><div class="post-head">${avatar(item.author, item.author_id)}
    <div><strong>${e(item.author)}</strong> <small><time datetime="${item.created_at.toISOString()}">${dateFormatter.format(item.created_at)}</time>${item.edited && !item.removed ? ' · editado' : ''}</small></div></div>
    ${item.removed ? '<p class="removed"><em>Comentário removido.</em></p>' : `<p class="post-body">${linkify(item.body ?? '', links)}</p>`}
    ${item.removed ? '' : `<div class="post-tools">${remove(item)}</div>${edit(item)}${report(item)}`}
    ${root && !item.removed && !suspendedUntil ? `<details><summary>Responder</summary><form method="post" action="/posts/${post.id}/comments">
      <input type="hidden" name="parent" value="${item.id}"><label>Resposta<textarea name="body" required maxlength="2000" rows="2"></textarea></label>
      <button class="secondary">Responder</button></form></details>` : ''}
    ${root && replies(item.id).length ? `<ul class="post-replies">${replies(item.id).map(reply => comment(reply, false)).join('')}</ul>` : ''}</li>`;
  return page('Publicação', `<main id="main-content" class="access-panel posts-page" tabindex="-1" data-feed-live data-post="${post.id}" data-after="${post.id}">
    ${header(moderator)}
    <h1>Publicação</h1>
    <p><a href="/posts">Voltar ao Feed</a></p>
    ${status(message, error)}
    ${fresh}
    ${postArticle(post, viewer, moderator, true, links)}
    <section id="comentarios" aria-labelledby="comments-title"><h2 id="comments-title">Comentários</h2>
      ${roots.length ? `<ul class="post-comments">${roots.map(item => comment(item, true)).join('')}</ul>` : '<p>Nenhum comentário ainda.</p>'}
      ${suspendedUntil ? '' : `<form method="post" action="/posts/${post.id}/comments" class="post-compose composer-card">
        <label class="wide">Novo comentário<textarea name="body" required maxlength="2000" rows="3"></textarea></label><button>Comentar</button></form>`}
    </section>
  </main>`, '/posts-live.js');
}

export function peoplePage(moderator: boolean, following: { account_id: string; name: string }[], username: string, message = '', error = false) {
  return page('Pessoas', `<main id="main-content" class="access-panel posts-page" tabindex="-1">
    ${header(moderator, '/posts/people')}
    <h1>Pessoas que você segue</h1>
    ${status(message, error)}
    <p class="people-links"><a href="/posts/u/${e(username)}/followers">Quem me segue</a> <a href="/posts/u/${e(username)}/following">Quem eu sigo</a>
      <a href="/posts/search?type=people">Buscar pessoas</a> <a href="/posts/blocked">Pessoas bloqueadas</a></p>
    <form method="post" action="/posts/follow" class="post-compose">
      <label>Nome de usuário ou código de 11 caracteres<input name="who" required maxlength="40" autocomplete="off"></label>
      <input type="hidden" name="action" value="follow"><button>Seguir</button>
      <small>Só perfis que permitiram ser encontrados aparecem aqui.</small>
    </form>
    ${following.length ? `<ul class="community-list">${following.map(item => `<li><strong>${e(item.name)}</strong>
      <form method="post" action="/posts/follow"><input type="hidden" name="account" value="${item.account_id}">
        <input type="hidden" name="action" value="unfollow"><input type="hidden" name="back" value="/posts/people"><button class="secondary">Deixar de seguir</button></form>${blockForm(item.account_id, item.name, '/posts/people')}</li>`).join('')}</ul>`
      : '<p>Você não segue ninguém.</p>'}
  </main>`, '/posts-live.js');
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
      ${queue.reports.length ? `<ul>${queue.reports.map(item => `<li><div><strong>${e(item.target)}</strong> · ${reportReasons[item.reason]} · ${item.comment_id ? 'comentário' : 'publicação'}
        <blockquote>${item.excerpt === null ? `<em>${item.comment_id ? 'Comentário' : 'Publicação'} já removida.</em>` : e(item.excerpt)}</blockquote>
        ${item.seen !== null && item.excerpt !== null && item.seen !== item.excerpt ? `<blockquote><small>Texto quando foi denunciado</small><br>${e(item.seen)}</blockquote>` : ''}
        ${item.image_id ? `<a class="post-image" href="/posts/images/${item.image_id}" target="_blank" rel="noopener"><img src="/posts/images/${item.image_id}" alt="Print da publicação denunciada" loading="lazy"></a>` : ''}
        <a href="/posts/${item.post_id}">Abrir publicação</a></div>
        <form method="post" action="/posts/moderation/${item.id}"><label for="decision-${item.id}">Decisão</label><select id="decision-${item.id}" name="decision">
          <option value="dismiss">Arquivar</option><option value="remove">Ocultar o conteúdo</option><option value="suspend">Ocultar e suspender do Feed</option></select>
          <label>Horas de suspensão<input name="hours" type="number" min="1" max="8760" value="24" required></label>
          <button class="secondary">Decidir</button></form></li>`).join('')}</ul>` : '<p>Nenhuma denúncia aberta.</p>'}
    </section>
    <section aria-labelledby="open-profiles"><h2 id="open-profiles">Perfis denunciados</h2>
      <p><small>Mostra o título e a bio vistos na denúncia. Limpar apaga título, bio, linguagens e a foto de perfil; a pessoa pode preencher de novo.</small></p>
      ${profiles.length ? `<ul>${profiles.map(item => `<li><div>${avatar(item.target, item.target_id)} <strong>${e(item.target)}</strong> (@${e(item.username)}) · ${reportReasons[item.reason]}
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
  </main>`, '/posts-live.js');
}
