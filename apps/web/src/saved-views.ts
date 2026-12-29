import type { SavedItem } from './saved.ts';
import { brand, dateFormatter, escapeHtml, page } from './views.ts';

// Links para a mensagem. `older` vem de olderParam (página em que ela está); os identificadores são do banco.
export function savedHref(item: SavedItem, older: string) {
  const anchor = `${older}#m-${item.kind}-${item.message}`;
  if (item.kind === 'direct') return `/direct?workspace=${item.workspace}&conversation=${item.conversation}${anchor}`;
  if (item.kind === 'thread') return `/threads?workspace=${item.workspace}&channel=${item.channel}&message=${item.parent}${anchor}`;
  return `/?workspace=${item.workspace}&channel=${item.channel}${anchor}`;
}

export function savedPage(items: (SavedItem & { href?: string })[], status = '') {
  const action = (item: SavedItem, name: string, text: string) =>
    `<form method="post" action="/saved"><input type="hidden" name="id" value="${item.id}"><input type="hidden" name="action" value="${name}"><button class="secondary">${text}</button></form>`;
  const card = (item: SavedItem & { href?: string }) => {
    const where = item.kind === 'direct' ? 'Conversa direta' : `${item.kind === 'thread' ? 'Thread em ' : ''}#${item.room}`;
    return `<li><article${item.done ? ' class="saved-done"' : ''}>
        <p><strong>${escapeHtml(item.author)}</strong> <small>${escapeHtml(where)} · ${escapeHtml(item.space)} · <time datetime="${item.sent_at.toISOString()}">${dateFormatter.format(item.sent_at)}</time></small></p>
        <p class="saved-body">${escapeHtml(item.body)}</p>
        <div class="saved-actions">${item.href ? `<a href="${escapeHtml(item.href)}">Ver mensagem</a>` : action(item, 'open', 'Ver mensagem')}
          ${item.done ? action(item, 'reopen', 'Reabrir') : action(item, 'done', 'Concluir')}${action(item, 'remove', 'Remover')}</div>
      </article></li>`;
  };
  const section = (title: string, list: typeof items, empty: string) =>
    `<h2>${title}</h2>${list.length ? `<ul class="saved-list">${list.map(card).join('')}</ul>` : `<p>${empty}</p>`}`;
  return page('Salvos', `<main id="main-content" class="access-panel saved" tabindex="-1">
    <header class="feed-title">${brand}<nav aria-label="Navegação"><a href="/">Voltar ao workspace</a></nav></header>
    <h1>Salvos</h1>
    <p>Só você vê esta lista. Mensagens apagadas ou de lugares que você deixou de acessar saem dela.</p>
    ${status ? `<p role="status">${escapeHtml(status)}</p>` : ''}
    ${section('Para depois', items.filter(item => !item.done), 'Nada salvo. Use "Mais" em uma mensagem e escolha "Salvar".')}
    ${section('Concluídos', items.filter(item => item.done), 'Nada concluído ainda.')}
  </main>`);
}
