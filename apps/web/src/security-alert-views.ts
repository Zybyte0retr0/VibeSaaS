import { dateText } from './account-views.ts';
import { alertTitles, type AlertRow } from './security-alerts.ts';
import { brand, escapeHtml as esc, page } from './views.ts';

// Página /settings/alerts: histórico dos alertas da conta, "Marcar como visto" e "Não fui eu". Todo texto dinâmico passa por escape.
const time = (date: Date) => `<time datetime="${date.toISOString()}">${esc(dateText(date))}</time>`;

export function securityAlertsPage(rows: AlertRow[], outcome?: 'seen' | 'not_me', ended = 0) {
  const unseen = rows.filter(row => !row.seen);
  const item = (row: AlertRow) => `<li class="alert-item${row.seen ? '' : ' alert-unseen'}">
        <p><strong>${esc(alertTitles[row.kind])}</strong>${row.detail ? `<br><span>${esc(row.detail)}</span>` : ''}<br>
          <small>${time(row.created)} · ${row.seen ? (row.how === 'not_me' ? 'marcado como "não fui eu"' : 'visto') : '<strong>ainda não visto</strong>'}</small></p>
        ${row.seen ? '' : `<form method="post" action="/settings/alerts/seen"><input type="hidden" name="id" value="${esc(row.id)}"><button class="secondary" aria-label="Marcar como visto: ${esc(alertTitles[row.kind])}">Marcar como visto</button></form>
        <form method="post" action="/settings/alerts/not-me"><input type="hidden" name="id" value="${esc(row.id)}"><button class="secondary" aria-label="Não fui eu: ${esc(alertTitles[row.kind])}">Não fui eu</button></form>`}
      </li>`;
  return page('Alertas de segurança', `<main id="main-content" class="access-panel settings" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="/settings#security">Segurança</a> <a href="/settings">Configurações</a></nav></header>
    <h1>Alertas de segurança</h1>
    <p>Avisos dentro do TalkByte (não enviamos e-mail) sobre acessos de aparelhos novos e alterações críticas na sua conta: troca de senha, verificação em duas etapas, passkeys, exportação de dados, exclusão agendada e revogação emergencial. Cada aviso fica visível no topo das páginas até você marcá-lo como visto, e é apagado depois de 90 dias.</p>
    ${outcome === 'seen' ? '<p role="status" class="notice">Marcado como visto.</p>' : ''}
    ${outcome === 'not_me' ? `<div role="status" class="notice"><p><strong>Sessões encerradas.</strong> ${ended === 0 ? 'Não havia outras sessões abertas.' : ended === 1 ? '1 outra sessão foi encerrada.' : `${ended} outras sessões foram encerradas.`} Os dispositivos lembrados também foram esquecidos. Agora <a href="/settings#password">troque a senha</a> e, se puder, ative a <a href="/settings#security">verificação em duas etapas</a> ou uma passkey.</p></div>` : ''}
    ${unseen.length ? `<div class="alert-actions"><form method="post" action="/settings/alerts/seen"><input type="hidden" name="id" value="all"><button>Marcar todos como vistos</button></form>
      <form method="post" action="/settings/alerts/not-me"><input type="hidden" name="id" value="all"><button class="secondary">Não fui eu: encerrar outras sessões</button></form></div>
    <p class="hint">"Não fui eu" encerra todas as outras sessões, esquece os dispositivos lembrados e leva você à troca da senha. A sua sessão atual continua aberta.</p>` : '<p>Nenhum alerta pendente.</p>'}
    ${rows.length ? `<h2>Histórico recente</h2><ul class="alert-list">${rows.map(item).join('')}</ul>` : '<p>Nenhum alerta registrado.</p>'}
  </main>`);
}
