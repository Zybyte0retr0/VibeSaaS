import { avatar, escapeHtml, page } from './views.ts';
import { header, postArticle, status } from './post-views.ts';
import { languageLabels, postLanguages, reportReasons, type PostItem } from './posts.ts';
import type { DevProfile } from './devprofile.ts';

const e = escapeHtml;

export function devProfilePage(viewer: string, moderator: boolean, profile: DevProfile, posts: { items: PostItem[]; next: string | null }, message = '') {
  const more = posts.next ? `<nav class="pager" aria-label="Páginas"><a rel="next" href="/posts/u/${e(profile.username)}?before=${e(posts.next)}">Publicações mais antigas</a></nav>` : '';
  const action = profile.is_self
    ? '<a class="secondary" href="/posts/profile">Editar perfil</a>'
    : `<form method="post" action="/posts/follow"><input type="hidden" name="account" value="${profile.account_id}">
        <input type="hidden" name="action" value="${profile.is_following ? 'unfollow' : 'follow'}">
        <input type="hidden" name="back" value="/posts/u/${e(profile.username)}">
        <button class="secondary" aria-pressed="${profile.is_following}">${profile.is_following ? 'Deixar de seguir' : 'Seguir'}</button></form>`;
  return page(`${profile.name} (@${profile.username})`, `<main id="main-content" class="access-panel posts-page dev-profile" tabindex="-1">
    ${header(moderator, profile.is_self ? '/posts/profile' : '')}
    ${status(message)}
    <section class="dev-card" aria-labelledby="dev-name">
      <div class="post-head">${avatar(profile.name)}<div><h1 id="dev-name">${e(profile.name)}</h1><small>@${e(profile.username)}</small></div></div>
      ${profile.headline ? `<p class="dev-headline">${e(profile.headline)}</p>` : ''}
      ${profile.bio ? `<p class="post-body">${e(profile.bio)}</p>` : profile.is_self ? '<p><small>Você ainda não escreveu uma bio.</small></p>' : ''}
      ${profile.languages.length ? `<ul class="dev-languages" aria-label="Linguagens">${profile.languages.map(item =>
        `<li>${e(languageLabels[item] ?? item)}</li>`).join('')}</ul>` : ''}
      <p class="dev-counts"><span><strong>${profile.followers}</strong> ${profile.followers === 1 ? 'seguidor' : 'seguidores'}</span> · <span><strong>${profile.following}</strong> seguindo</span></p>
      ${profile.is_self && !profile.discoverable ? '<p class="notice">Só você vê este perfil. Para outras pessoas encontrarem, marque “Permitir que outras contas encontrem meu perfil” em <a href="/profile">Perfil</a>.</p>' : ''}
      ${action}
      ${profile.is_self ? '' : `<details class="post-report"><summary>Denunciar perfil</summary><form method="post" action="/posts/u/${e(profile.username)}/report">
        <label for="profile-reason">Motivo</label><select id="profile-reason" name="reason">${Object.entries(reportReasons).map(([value, label]) =>
          `<option value="${value}">${label}</option>`).join('')}</select><button class="secondary">Enviar denúncia</button></form></details>`}
    </section>
    <h2>Publicações</h2>
    ${posts.items.length ? posts.items.map(item => postArticle(item, viewer, moderator, false)).join('') : '<p>Nenhuma publicação por aqui.</p>'}
    ${more}
  </main>`);
}

export function editDevProfilePage(moderator: boolean, username: string, value: { headline: string; bio: string; languages: string[] },
  message = '', error = false) {
  return page('Meu perfil de dev', `<main id="main-content" class="access-panel posts-page" tabindex="-1">
    ${header(moderator, '/posts/profile')}
    <h1>Meu perfil de dev</h1>
    ${status(message, error)}
    <p class="feed-info">Visível no Feed para quem permitiu ser encontrado em <a href="/profile">Perfil</a>. Sem links, e-mails ou telefones.
      <a href="/posts/u/${e(username)}">Ver meu perfil público</a>.</p>
    <form method="post" action="/posts/profile" class="post-compose">
      <label>Título (até 60 caracteres)<input name="headline" maxlength="60" value="${e(value.headline)}" autocomplete="off"></label>
      <label class="wide">Bio (até 280 caracteres)<textarea name="bio" maxlength="280" rows="4">${e(value.bio)}</textarea></label>
      <fieldset class="wide"><legend>Linguagens (até 5)</legend><div class="chip-options dev-language-options">${postLanguages.filter(item => item !== 'text').map(item =>
        `<label><input type="checkbox" name="language" value="${item}"${value.languages.includes(item) ? ' checked' : ''}> ${e(languageLabels[item])}</label>`).join('')}</div></fieldset>
      <button>Salvar perfil</button>
    </form>
  </main>`);
}
