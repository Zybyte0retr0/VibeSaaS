import { avatar, escapeHtml, page } from './views.ts';
import { blockForm, header, postArticle, status } from './post-views.ts';
import { languageLabels, postLanguages, reportReasons, type PostItem } from './posts.ts';
import type { DevProfile } from './devprofile.ts';
import { appealDays, maxAppealText, type ProfileNotice } from './profile-appeals.ts';

const e = escapeHtml;

export function devProfilePage(viewer: string, moderator: boolean, profile: DevProfile, posts: { items: PostItem[]; next: string | null }, message = '', personStatus = '') {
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
      <div class="post-head">${avatar(profile.name, profile.account_id)}<div><h1 id="dev-name">${e(profile.name)}</h1><small>@${e(profile.username)}</small>${personStatus}</div></div>
      ${profile.headline ? `<p class="dev-headline">${e(profile.headline)}</p>` : ''}
      ${profile.bio ? `<p class="post-body">${e(profile.bio)}</p>` : profile.is_self ? '<p><small>Você ainda não escreveu uma bio.</small></p>' : ''}
      ${profile.languages.length ? `<ul class="dev-languages" aria-label="Linguagens">${profile.languages.map(item =>
        `<li>${e(languageLabels[item] ?? item)}</li>`).join('')}</ul>` : ''}
      <p class="dev-counts"><a href="/posts/u/${e(profile.username)}/followers"><strong>${profile.followers}</strong> ${profile.followers === 1 ? 'seguidor' : 'seguidores'}</a> · <a href="/posts/u/${e(profile.username)}/following"><strong>${profile.following}</strong> seguindo</a></p>
      ${profile.is_self && !profile.discoverable ? '<p class="notice">Só você vê este perfil. Para outras pessoas encontrarem, marque “Permitir que outras contas encontrem meu perfil” em <a href="/profile">Perfil</a>.</p>' : ''}
      ${action}
      ${profile.is_self ? '' : `<details class="post-report"><summary>Denunciar perfil</summary><form method="post" action="/posts/u/${e(profile.username)}/report">
        <label for="profile-reason">Motivo</label><select id="profile-reason" name="reason">${Object.entries(reportReasons).map(([value, label]) =>
          `<option value="${value}">${label}</option>`).join('')}</select><button class="secondary">Enviar denúncia</button></form></details>`}
      ${profile.is_self ? '' : blockForm(profile.account_id, profile.name, '/posts/blocked')}
    </section>
    <h2>Publicações</h2>
    ${posts.items.length ? posts.items.map(item => postArticle(item, viewer, moderator, false)).join('') : '<p>Nenhuma publicação por aqui.</p>'}
    ${more}
  </main>`, '/posts-live.js');
}

export function editDevProfilePage(moderator: boolean, username: string, value: { headline: string; bio: string; languages: string[] },
  message = '', error = false, notices: ProfileNotice[] = []) {
  return page('Meu perfil de dev', `<main id="main-content" class="access-panel posts-page" tabindex="-1">
    ${header(moderator, '/posts/profile')}
    <h1>Meu perfil de dev</h1>
    ${status(message, error)}
    ${notices.length ? noticesSection(notices) : ''}
    <p class="feed-info">Visível no Feed para quem permitiu ser encontrado em <a href="/profile">Perfil</a>. Sem links, e-mails ou telefones.
      <a href="/posts/u/${e(username)}">Ver meu perfil público</a>.</p>
    <form method="post" action="/posts/profile" class="post-compose">
      <label>Título (até 60 caracteres)<input name="headline" maxlength="60" value="${e(value.headline)}" autocomplete="off"></label>
      <label class="wide">Bio (até 280 caracteres)<textarea name="bio" maxlength="280" rows="4">${e(value.bio)}</textarea></label>
      <fieldset class="wide"><legend>Linguagens (até 5)</legend><div class="chip-options dev-language-options">${postLanguages.filter(item => item !== 'text').map(item =>
        `<label><input type="checkbox" name="language" value="${item}"${value.languages.includes(item) ? ' checked' : ''}> ${e(languageLabels[item])}</label>`).join('')}</div></fieldset>
      <button>Salvar perfil</button>
    </form>
  </main>`, '/posts-live.js');
}

const dates = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });
const appealLabels = { none: '', open: 'Recurso em análise pela moderação.', upheld: 'Recurso analisado: a decisão foi mantida.',
  accepted: 'Recurso aceito: a decisão foi revertida.' } as const;

function noticesSection(notices: ProfileNotice[]) {
  return `<section class="moderation-notices" aria-labelledby="profile-notices"><h2 id="profile-notices">Avisos da moderação</h2>
    <p><small>Quem denunciou não é revelado. Você pode recorrer uma vez por aviso, em até ${appealDays} dias. A foto de perfil removida não volta com o recurso; envie outra.</small></p>
    <ul>${notices.map(item => `<li><p><strong>${item.decision === 'suspend' ? 'Perfil limpo e conta suspensa do Feed' : 'Perfil limpo'}</strong>
      em <time datetime="${item.created_at.toISOString()}">${dates.format(item.created_at)}</time> · motivo da denúncia: ${reportReasons[item.reason]}.
      ${item.suspended_until ? `Suspensão até <time datetime="${item.suspended_until.toISOString()}">${dates.format(item.suspended_until)}</time>.` : ''}</p>
      ${item.headline_before || item.bio_before ? `<blockquote><small>Texto removido</small><br>${item.headline_before ? `<strong>${e(item.headline_before)}</strong><br>` : ''}${e(item.bio_before)}</blockquote>` : ''}
      ${item.appeal_state === 'none' ? (item.can_appeal ? `<form method="post" action="/posts/profile/notices/${item.id}/appeal" class="post-compose">
        <label class="wide" for="appeal-${item.id}">Por que esta decisão deve ser revista? (10 a ${maxAppealText} caracteres)</label>
        <textarea id="appeal-${item.id}" name="text" required minlength="10" maxlength="${maxAppealText}" rows="3"></textarea>
        <button class="secondary">Enviar recurso</button></form>` : `<p><small>O prazo para recorrer terminou.</small></p>`)
        : `<p role="status"><small>${appealLabels[item.appeal_state]}</small></p>${item.appeal_text ? `<blockquote>${e(item.appeal_text)}</blockquote>` : ''}`}</li>`).join('')}</ul>
  </section>`;
}
