import { maxStatusLength, statusDurations, statusEmojis, type Status } from './status.ts';
import { dateFormatter, escapeHtml } from './views.ts';

// Texto de pessoa: sempre escapado. O emoji vem da lista fechada e leva o nome para o leitor de tela.
export function statusLine(status: Status | undefined, className = 'status-line') {
  if (!status) return '';
  const label = statusEmojis.find(item => item.code === status.emoji)?.label ?? '';
  return `<span class="${className}"><span role="img" aria-label="${label}" title="${label}">${status.emoji}</span>${status.body ? ` ${escapeHtml(status.body)}` : ''}</span>`;
}

export function statusForm(current: Status | undefined, error = '', saved = false) {
  return `<section id="status" aria-labelledby="status-title">
          <h2 id="status-title">Seu status</h2>
          <p>Aparece para quem divide um workspace ou uma conversa direta com você.</p>
          ${current ? `<p>${statusLine(current)}${current.expires_at ? ` <small>até ${dateFormatter.format(current.expires_at)}</small>` : ''}</p>` : '<p><small>Sem status.</small></p>'}
          <form method="post" action="/profile/status">
            <label>Emoji<select name="emoji">${statusEmojis.map(item =>
              `<option value="${item.code}"${current?.emoji === item.code ? ' selected' : ''}>${item.code} ${item.label}</option>`).join('')}</select></label>
            <label>Texto (opcional)<input name="body" maxlength="${maxStatusLength}" autocomplete="off" value="${escapeHtml(current?.body ?? '')}"></label>
            <label>Vale por<select name="duration">${statusDurations.map(([id, name]) =>
              `<option value="${id}"${id === 'today' ? ' selected' : ''}>${name}</option>`).join('')}</select></label>
            <button>Salvar status</button>
            ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
            ${saved ? '<span role="status">Status atualizado.</span>' : ''}
          </form>
          ${current ? '<form method="post" action="/profile/status"><input type="hidden" name="clear" value="1"><button class="secondary">Limpar status</button></form>' : ''}
        </section>`;
}
