import type { Mute } from './mutes.ts';
import { dateFormatter, escapeHtml, icon } from './views.ts';

export const muteLabel = (mute: Mute | null | undefined) =>
  !mute ? 'Silenciar' : mute.until ? `Silenciado até ${dateFormatter.format(mute.until)}` : 'Silenciado até reativar';
// Ícone com texto para leitor de tela, no item da lista.
export const muteMark = (mute: Mute | undefined) => mute ? `<span class="mute-mark">${icon('mute')}<span class="sr-only"> (silenciado)</span></span>` : '';
export const countBadge = (total: number) => total ? `<small class="badge" aria-label="${total} ${total === 1 ? 'menção não lida' : 'menções não lidas'}">${total > 99 ? '99+' : total}</small>` : '';

// Formulário nativo (funciona sem script). `action` já vem escapado pelo chamador.
export function muteMenu(kind: 'channel' | 'direct', target: string, action: string, mute: Mute | undefined) {
  const option = (value: string, text: string) => `<button class="secondary" name="duration" value="${value}">${text}</button>`;
  return `<details class="mute-menu" data-mute="${escapeHtml(target)}"><summary>${escapeHtml(muteLabel(mute))}</summary>
        <form method="post" action="${action}"><input type="hidden" name="kind" value="${kind}"><input type="hidden" name="target" value="${escapeHtml(target)}">
          <p>${kind === 'channel' ? 'Silenciado não soma no contador. Menções a você continuam contando.' : 'Silenciada não soma no contador.'}</p>
          ${kind === 'channel' ? `<label class="check"><input type="checkbox" name="mentions" value="1"${mute?.mentions ? ' checked' : ''}> Silenciar também as menções</label>` : ''}
          <div class="mute-options">${option('1h', 'Por 1 hora')}${option('tomorrow', 'Até amanhã')}${option('forever', 'Até reativar')}${mute ? option('off', 'Reativar') : ''}</div>
        </form></details>`;
}
