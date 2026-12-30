import { avatar, brand, closeMenu, dateFormatter, escapeHtml, icon, jump, menu, page, roleLabels, sidebarFooter, topNav, workspaceTools } from './views.ts';
import { beforeFor } from './older.ts';
import { topicLabels } from './posts.ts';
import type { Access, Viewer } from './auth.ts';
import type { Dashboard, Unread } from './dashboard.ts';

const count = new Intl.NumberFormat('pt-BR');
const plural = (n: number, one: string, many: string) => `${count.format(n)} ${n === 1 ? one : many}`;
const badge = (n: number) => `<span class="badge" aria-label="${n > 99 ? 'mais de 99 não lidas' : plural(n, 'não lida', 'não lidas')}">${n > 99 ? '99+' : n}</span>`;

// O ponto vermelho só existe quando o cartão tem novidade, com o mesmo aviso em texto para leitor de tela.
function card(id: string, title: string, fresh: number, body: string, note = '') {
  return `<section class="dash-card" aria-labelledby="${id}"><h2 id="${id}"${fresh ? ' class="has-news"' : ''}>${title}${fresh ? '<span class="sr-only"> (há novidades)</span>' : ''}</h2>${body}${note ? `<p class="dash-note">${note}</p>` : ''}</section>`;
}
const empty = (text: string) => `<p class="dash-empty">${text}</p>`;
const list = (items: string[]) => `<ul class="dash-list">${items.map(item => `<li>${item}</li>`).join('')}</ul>`;

// Todo texto de pessoas passa por escapeHtml; os links usam só identificadores gerados pelo servidor.
export function dashboardPage(viewer: Viewer, access: Access | undefined, data: Dashboard, error = '', github = false, status = '') {
  const space = access ? `workspace=${access.workspace_id}` : '';
  const news = data.workspace;
  const unreadTotal = news ? news.channels.reduce((sum, item) => sum + item.unread, 0) + news.directs.reduce((sum, item) => sum + item.unread, 0) : 0;
  const rows = (items: Unread[], href: (item: Unread) => string, mark = '') => list(items.map(item =>
    `<a href="${href(item)}">${mark ? `<span aria-hidden="true">${mark}</span>` : avatar(item.name, item.peer_id)}<span class="dash-name">${escapeHtml(item.name)}</span>${badge(item.unread)}</a>`));
  const cards = [
    access && news ? card('dash-direct', 'Mensagens diretas', news.directs.length,
      news.directs.length ? rows(news.directs, item => `/direct?${space}&amp;conversation=${item.id}`) : empty('Nenhuma mensagem direta nova.')) : '',
    access && news ? card('dash-mentions', 'Menções', news.mentions.length,
      news.mentions.length ? list(news.mentions.map(item =>
        `<a href="/?${space}&amp;channel=${item.channel_id}${item.older ? `&amp;before=${beforeFor(item.id)}` : ''}#m-channel-${item.id}"><span class="dash-name"><strong>${escapeHtml(item.author)}</strong> em #${escapeHtml(item.channel)}</span>
          <small>${escapeHtml(item.excerpt)}</small><time datetime="${item.created_at.toISOString()}">${dateFormatter.format(item.created_at)}</time></a>`))
        : empty('Ninguém mencionou você com @usuario.')) : '',
    access && news ? card('dash-channels', 'Canais com mensagens novas', news.channels.length,
      news.channels.length ? rows(news.channels, item => `/?${space}&amp;channel=${item.id}`, '#') : empty('Todos os canais estão em dia.')) : '',
    card('dash-communities', 'Comunidades que você segue', data.communities.filter(item => item.news > 0).length,
      data.communities.length ? list(data.communities.map(item =>
        `<a href="/communities/${item.id}"><span class="dash-name">${escapeHtml(item.name)}</span>
          <span class="badge" aria-label="${item.news > 99 ? 'mais de 99 novidades' : plural(item.news, 'novidade', 'novidades')}">${item.news > 99 ? '99+' : item.news}</span></a>`))
        : empty('Nada novo nas suas comunidades. <a href="/communities">Explorar comunidades</a>'),
      'Mostra mensagens novas desde a sua última visita.'),
    card('dash-feed', 'Em alta no Feed', data.trending.length,
      data.trending.length ? list(data.trending.map(item =>
        `<a href="/posts/${item.id}"><span class="dash-name"><strong>${escapeHtml(item.author)}</strong> · ${escapeHtml(topicLabels[item.topic] ?? item.topic)}</span>
          <small>${escapeHtml(item.excerpt)}</small>
          <span class="dash-count">${plural(item.likes, 'curtida', 'curtidas')} · ${plural(item.comments, 'comentário', 'comentários')}</span></a>`))
        : empty('Sem movimento novo no Feed. <a href="/posts">Abrir o Feed</a>'),
      'Em alta é só a contagem de curtidas e comentários de outras pessoas desde a sua última visita. O Feed continua cronológico, sem recomendação.')
  ].filter(Boolean).join('');
  return page('Dashboard', `<div class="workspace">
    <aside id="sidebar" aria-label="Navegação">
      <div class="side-title">${brand}${closeMenu}</div>
      <div class="options" tabindex="0" role="region" aria-label="Opções do dashboard">
      ${jump}
      ${access ? `<div class="workspace-label">${escapeHtml(access.workspace_name)} · ${roleLabels[access.role]}</div>` : ''}
      <nav aria-label="Painéis">
        <a href="/dashboard" aria-current="page">${icon('dash')}Dashboard</a>
        ${github ? `<a href="/dashboard/github">${icon('bolt')}Dashboard GitHub</a>` : ''}
        ${access ? `<a href="/?${space}">${icon('chat')}Abrir o workspace</a>` : ''}
        <a href="/workspaces">${icon('grid')}Trocar de workspace</a>
        <a href="/settings">${icon('gear')}Tela inicial e temas</a>
      </nav>
      ${access ? workspaceTools(access) : ''}
      </div>
      ${sidebarFooter(viewer)}
    </aside>
    <main id="main-content" tabindex="-1" class="conversation">
      <header>${menu}<h1>Dashboard</h1>${access ? topNav(access, 'dashboard') : ''}</header>
      ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
      ${status ? `<p role="status">${escapeHtml(status)}</p>` : ''}
      <div class="history dashboard" tabindex="0" role="region" aria-label="Resumo do que mudou">
        <div class="dash-head">
          <p>Olá, <strong>${escapeHtml(viewer.name)}</strong>. Novidades desde ${dateFormatter.format(data.since)}.</p>
          ${access && news ? `<form method="post" action="/dashboard/read"><button class="secondary"${unreadTotal ? '' : ' disabled'}>Marcar tudo como lido</button></form>` : ''}
        </div>
        ${access ? '' : '<p class="dash-empty">Você não tem um workspace ativo. <a href="/workspaces">Escolher um workspace</a> para ver mensagens e menções.</p>'}
        <div class="dash-grid">${cards}</div>
      </div>
    </main>
  </div>`);
}
