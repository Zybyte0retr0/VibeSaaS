import { avatar, brand, closeMenu, dateFormatter, escapeHtml, icon, jump, menu, page, roleLabels, sidebarFooter, topNav, workspaceTools } from './views.ts';
import { topicLabels } from './posts.ts';
import type { Access, Viewer } from './auth.ts';
import type { Dashboard, Unread } from './dashboard.ts';
import type { GithubPanel } from './github-link.ts';

const count = new Intl.NumberFormat('pt-BR');
const plural = (n: number, one: string, many: string) => `${count.format(n)} ${n === 1 ? one : many}`;
const badge = (n: number) => `<span class="badge" aria-label="${plural(n, 'não lida', 'não lidas')}">${n > 99 ? '99+' : n}</span>`;

function card(id: string, title: string, body: string, note = '') {
  return `<section class="dash-card" aria-labelledby="${id}"><h2 id="${id}">${title}</h2>${body}${note ? `<p class="dash-note">${note}</p>` : ''}</section>`;
}
const empty = (text: string) => `<p class="dash-empty">${text}</p>`;
const list = (items: string[]) => `<ul class="dash-list">${items.map(item => `<li>${item}</li>`).join('')}</ul>`;

// Todo texto de pessoas passa por escapeHtml; os links usam só identificadores gerados pelo servidor.
export function dashboardPage(viewer: Viewer, access: Access | undefined, data: Dashboard, error = '', github = false, status = '') {
  const space = access ? `workspace=${access.workspace_id}` : '';
  const news = data.workspace;
  const unreadTotal = news ? news.channels.reduce((sum, item) => sum + item.unread, 0) + news.directs.reduce((sum, item) => sum + item.unread, 0) : 0;
  const rows = (items: Unread[], href: (item: Unread) => string, mark = '') => list(items.map(item =>
    `<a href="${href(item)}">${mark ? `<span aria-hidden="true">${mark}</span>` : avatar(item.name)}<span class="dash-name">${escapeHtml(item.name)}</span>${badge(item.unread)}</a>`));
  const cards = [
    access && news ? card('dash-direct', 'Mensagens diretas',
      news.directs.length ? rows(news.directs, item => `/direct?${space}&amp;conversation=${item.id}`) : empty('Nenhuma mensagem direta nova.')) : '',
    access && news ? card('dash-mentions', 'Menções',
      news.mentions.length ? list(news.mentions.map(item =>
        `<a href="/?${space}&amp;channel=${item.channel_id}"><span class="dash-name"><strong>${escapeHtml(item.author)}</strong> em #${escapeHtml(item.channel)}</span>
          <small>${escapeHtml(item.excerpt)}</small><time datetime="${item.created_at.toISOString()}">${dateFormatter.format(item.created_at)}</time></a>`))
        : empty('Ninguém mencionou você com @usuario.')) : '',
    access && news ? card('dash-channels', 'Canais com mensagens novas',
      news.channels.length ? rows(news.channels, item => `/?${space}&amp;channel=${item.id}`, '#') : empty('Todos os canais estão em dia.')) : '',
    card('dash-communities', 'Comunidades que você segue',
      data.communities.length ? list(data.communities.map(item =>
        `<a href="/communities/${item.id}"><span class="dash-name">${escapeHtml(item.name)}</span>
          <span class="badge" aria-label="${plural(item.news, 'novidade', 'novidades')}">${item.news > 99 ? '99+' : item.news}</span></a>`))
        : empty('Nada novo nas suas comunidades. <a href="/communities">Explorar comunidades</a>'),
      'Mostra mensagens novas desde a sua última visita.'),
    card('dash-feed', 'Em alta no Feed',
      data.trending.length ? list(data.trending.map(item =>
        `<a href="/posts/${item.id}"><span class="dash-name"><strong>${escapeHtml(item.author)}</strong> · ${escapeHtml(topicLabels[item.topic] ?? item.topic)}</span>
          <small>${escapeHtml(item.excerpt)}</small>
          <span class="dash-count">${plural(item.likes, 'curtida', 'curtidas')} · ${plural(item.comments, 'comentário', 'comentários')}</span></a>`))
        : empty('Sem movimento novo no Feed. <a href="/posts">Abrir o Feed</a>'),
      'Em alta é só a contagem de curtidas e comentários de outras pessoas desde a sua última visita. O Feed continua cronológico, sem recomendação.')
  ].filter(Boolean).join('');
  return shell('Dashboard', viewer, access, github, false, `${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
      ${status ? `<p role="status">${escapeHtml(status)}</p>` : ''}
      <div class="history dashboard" tabindex="0" role="region" aria-label="Resumo do que mudou">
        <div class="dash-head">
          <p>Olá, <strong>${escapeHtml(viewer.name)}</strong>. Novidades desde ${dateFormatter.format(data.since)}.</p>
          ${access && news ? `<form method="post" action="/dashboard/read"><button class="secondary"${unreadTotal ? '' : ' disabled'}>Marcar tudo como lido</button></form>` : ''}
        </div>
        ${access ? '' : '<p class="dash-empty">Você não tem um workspace ativo. <a href="/workspaces">Escolher um workspace</a> para ver mensagens e menções.</p>'}
        <div class="dash-grid">${cards}</div>
      </div>`);
}

// Lateral, cabeçalho e rodapé compartilhados pelos dois painéis.
function shell(title: string, viewer: Viewer, access: Access | undefined, github: boolean, onGithub: boolean, content: string) {
  const space = access ? `workspace=${access.workspace_id}` : '';
  return page(title, `<div class="workspace">
    <aside id="sidebar" aria-label="Navegação">
      <div class="side-title">${brand}${closeMenu}</div>
      <div class="options" tabindex="0" role="region" aria-label="Opções do dashboard">
      ${jump}
      ${access ? `<div class="workspace-label">${escapeHtml(access.workspace_name)} · ${roleLabels[access.role]}</div>` : ''}
      <nav aria-label="Painéis">
        <a href="/dashboard"${onGithub ? '' : ' aria-current="page"'}>${icon('dash')}Dashboard</a>
        ${github ? `<a href="/dashboard/github"${onGithub ? ' aria-current="page"' : ''}>${icon('bolt')}Dashboard GitHub</a>` : ''}
        ${access ? `<a href="/?${space}">${icon('chat')}Abrir o workspace</a>` : ''}
        <a href="/workspaces">${icon('grid')}Trocar de workspace</a>
        <a href="/settings">${icon('gear')}Tela inicial e temas</a>
      </nav>
      ${access ? workspaceTools(access) : ''}
      </div>
      ${sidebarFooter(viewer)}
    </aside>
    <main id="main-content" tabindex="-1" class="conversation">
      <header>${menu}<h1>${title}</h1>${access ? topNav(access, 'dashboard') : ''}</header>
      ${content}
    </main>
  </div>`);
}

const initials = (value: string) => escapeHtml(Array.from(value.trim())[0]?.toUpperCase() ?? 'G');
const day = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });

// Dashboard GitHub. Nome, repositório, título e mensagem vêm do GitHub: sempre escapados. Links só para github.com
// (validados em github-link.ts). O avatar não é carregado (a política de conteúdo só aceita imagens do próprio servidor).
export function githubDashboardPage(viewer: Viewer, access: Access | undefined, panel: GithubPanel | 'revoked' | 'unavailable') {
  if (typeof panel === 'string') {
    return shell('Dashboard GitHub', viewer, access, true, true, `<div class="history dashboard" tabindex="0" role="region" aria-label="Dashboard GitHub">
      <p class="dash-empty" role="alert">${panel === 'revoked'
        ? 'O GitHub não aceita mais a autorização desta conta (ou a chave local mudou). Vincule o GitHub de novo em <a href="/settings">Configurações</a>.'
        : 'O GitHub está indisponível agora ou o limite de requisições foi atingido. Tente novamente em alguns minutos.'}</p></div>`);
  }
  const link = (text: string, url: string | null) => url ? `<a href="${escapeHtml(url)}" rel="noopener noreferrer" target="_blank">${escapeHtml(text)}</a>` : escapeHtml(text);
  const unavailable = empty('Não foi possível carregar esta parte agora.');
  const stats = panel.contributions ? `<dl class="dash-stats">
      <div><dt>Total</dt><dd>${count.format(panel.contributions.total)}</dd></div>
      <div><dt>Commits</dt><dd>${count.format(panel.contributions.commits)}</dd></div>
      <div><dt>PRs</dt><dd>${count.format(panel.contributions.pullRequests)}</dd></div>
      <div><dt>Issues</dt><dd>${count.format(panel.contributions.issues)}</dd></div>
      <div><dt>Revisões</dt><dd>${count.format(panel.contributions.reviews)}</dd></div></dl>` : unavailable;
  const cards = [
    card('gh-profile', 'Perfil GitHub', `<p class="dash-profile"><span class="avatar" aria-hidden="true">${initials(panel.name || panel.login)}</span>
      <span><strong>${escapeHtml(panel.name || panel.login)}</strong><br><small>${link('@' + panel.login, `https://github.com/${panel.login}`)}</small></span></p>`,
    'Dados públicos e de leitura (escopo read:user), guardados por até 10 minutos.'),
    card('gh-week', 'Contribuições da semana', stats,
      `Contribuições públicas dos últimos 7 dias, desde ${dateFormatter.format(panel.from)}. Atividade privada não entra na conta.`),
    card('gh-prs', 'Pull requests abertos', panel.pulls === null ? unavailable : panel.pulls.length ? list(panel.pulls.map(item =>
      `<span class="dash-name">${link(item.title || `PR #${item.number}`, item.url)}</span>
        <small>${escapeHtml(item.repo)}${item.repo ? ' · ' : ''}#${item.number} · atualizado em ${day.format(item.updated)}</small>`)) : empty('Nenhum pull request público aberto.')),
    card('gh-commits', 'Commits recentes', panel.commits === null ? unavailable : panel.commits.length ? list(panel.commits.map(item =>
      `<span class="dash-name">${escapeHtml(item.message || '(sem mensagem)')}</span>
        <small>${escapeHtml(item.repo)}${item.repo ? ' · ' : ''}<code>${escapeHtml(item.sha)}</code> · ${day.format(item.at)}</small>`)) : empty('Nenhum commit público recente.'),
    'Vem dos eventos públicos de push; o GitHub mostra os mais recentes.')
  ].join('');
  return shell('Dashboard GitHub', viewer, access, true, true, `${panel.note ? `<p role="status">${escapeHtml(panel.note)}</p>` : ''}
      <div class="history dashboard" tabindex="0" role="region" aria-label="Resumo do GitHub">
        <div class="dash-grid">${cards}</div>
      </div>`);
}
