import type { Access, Viewer } from './auth.ts';
import { permits } from './auth.ts';
import { excerpt, type SearchResult, type SearchScope } from './message-search.ts';
import {
  brand, closeMenu, dateFormatter, escapeHtml, icon, jump, menu, page, roleLabels, searchForm, sidebarFooter, topNav, workspaceTools
} from './views.ts';

const open = (kind: string) => kind === 'direct' ? 'Abrir conversa' : kind === 'thread' ? 'Abrir thread' : 'Abrir mensagem';
const scopeLabels: Record<SearchScope, string> = { all: 'Tudo', channels: 'Canais e threads', direct: 'Conversas diretas' };

export function searchPage(
  viewer: Viewer, access: Access, term: string, scope: SearchScope, result: SearchResult | undefined, error = '', archive = false
) {
  const query = `workspace=${access.workspace_id}&amp;q=${encodeURIComponent(term)}`;
  const scopes = (Object.keys(scopeLabels) as SearchScope[]).filter(item => item !== 'direct' || permits(access.role, 'write'));
  const tabs = scopes.map(item => `<a href="/search?${query}${item === 'all' ? '' : `&amp;scope=${item}`}"${item === scope ? ' aria-current="page"' : ''}>${scopeLabels[item]}</a>`).join('');
  const items = result?.hits.map(hit => `<li>
      <p class="hit-where"><span>${escapeHtml(hit.where)}</span> · <strong>${escapeHtml(hit.author)}</strong> · <time datetime="${hit.created_at.toISOString()}">${dateFormatter.format(hit.created_at)}</time></p>
      <p class="hit-text">${excerpt(hit.body, term).map(piece => piece.mark ? `<mark>${escapeHtml(piece.text)}</mark>` : escapeHtml(piece.text)).join('')}</p>
      <a href="${escapeHtml(hit.href)}" aria-label="${open(hit.kind)} de ${escapeHtml(hit.author)} em ${escapeHtml(hit.where)}">${open(hit.kind)}</a>
    </li>`).join('');
  return page(term ? `Busca: ${term}` : 'Buscar mensagens', `<div class="workspace">
    <aside id="sidebar" aria-label="Navegação">
      <div class="side-title">${brand}${closeMenu}</div>
      <div class="options" tabindex="0" role="region" aria-label="Opções da busca">
      ${jump}
      <div class="workspace-label">${escapeHtml(access.workspace_name)} · ${roleLabels[access.role]}</div>
      <nav aria-label="Atalhos"><a href="/?workspace=${access.workspace_id}">${icon('chat')}Voltar ao workspace</a></nav>
      ${searchForm(access, term, scope)}
      ${workspaceTools(access)}
      </div>
      ${sidebarFooter(viewer)}
    </aside>
    <main id="main-content" tabindex="-1" class="conversation">
      <header>${menu}<h1>Buscar mensagens</h1>${topNav(access)}</header>
      <section tabindex="0" class="history search-results" aria-label="Resultados da busca">
        <p class="search-help">Procura em canais e threads deste workspace e nas conversas diretas de que você participa. Mensagens apagadas não aparecem.</p>
        ${term || error ? `<nav class="search-scope" aria-label="Onde buscar">${tabs}</nav>` : ''}
        ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
        ${result ? `<h2 role="status">${result.hits.length ? `Resultados para “${escapeHtml(term)}”` : `Nenhum resultado para “${escapeHtml(term)}”`}</h2>` : ''}
        ${items ? `<ol class="hits">${items}</ol>` : ''}
        ${result?.next ? `<p><a class="more" href="/search?${query}${scope === 'all' ? '' : `&amp;scope=${scope}`}&amp;before=${result.next}">Resultados mais antigos</a></p>` : ''}
        ${archive ? `<p><a href="/search?${query}${scope === 'all' ? '' : `&amp;scope=${scope}`}">Voltar aos resultados mais recentes</a></p>` : ''}
      </section>
    </main>
  </div>`);
}
