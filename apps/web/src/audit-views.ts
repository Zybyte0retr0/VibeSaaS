import { dateText } from './account-views.ts';
import { auditActions } from './audit-migration.ts';
import type { TrailFilter, TrailRow } from './audit.ts';
import { brand, escapeHtml as esc, page } from './views.ts';

// Tela da trilha de auditoria para responsáveis (só metadados: ator, ação, alvo, resultado, correlação e prefixo de IP).
const resultLabels: Record<string, string> = { ok: 'Concluído', denied: 'Negado', failed: 'Falhou' };
const short = (id: string) => `<code title="${esc(id)}">${esc(id.slice(0, 8))}</code>`;
const prefixes = ['login', 'password', 'twofactor', 'trusted_device', 'session', 'account', 'data', 'device', 'audit', 'incident', 'privacy', 'community', 'moderation', 'erasure', 'passkey', 'emergency'];

export function auditPage(data: { rows: TrailRow[]; next?: string }, filter: TrailFilter, error = '') {
  const value = (name: keyof TrailFilter) => esc(filter[name] ?? '');
  const query = (cursor: string) => new URLSearchParams({ ...Object.fromEntries(Object.entries(filter).filter(([key, item]) => key !== 'cursor' && item)), cursor }).toString();
  const known = [...new Set([...prefixes, ...auditActions.map(action => action.split('.')[0])])];
  return page('Trilha de auditoria', `<main id="main-content" class="access-panel settings privacy" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="/settings/privacy">Central de privacidade</a> <a href="/settings/privacy/audit/verify">Integridade da trilha</a></nav></header>
    <h1>Trilha de auditoria</h1>
    <p>Eventos críticos da operação: ator, ação, alvo, resultado e id de correlação da requisição. <strong>Nunca</strong> aparecem conteúdo de mensagens, prompts, senhas, tokens nem e-mails; o endereço de rede é só o prefixo (IPv4 /24, IPv6 /48). Consultar esta tela também fica registrado.</p>
    ${error ? `<p role="alert" class="error">${esc(error)}</p>` : ''}
    <form method="get" action="/settings/privacy/audit" class="audit-filter">
      <label>Grupo ou ação (ex.: login ou login.failure)<input name="action" maxlength="61" list="audit-actions" value="${value('action')}" autocomplete="off" spellcheck="false"></label>
      <datalist id="audit-actions">${known.map(item => `<option value="${esc(item)}"></option>`).join('')}${auditActions.map(item => `<option value="${esc(item)}"></option>`).join('')}</datalist>
      <label>Conta (id inteiro ou os 8 primeiros caracteres)<input name="actor" maxlength="36" value="${value('actor')}" autocomplete="off" spellcheck="false"></label>
      <label>Resultado<select name="result"><option value="">Todos</option>${Object.entries(resultLabels).map(([id, label]) => `<option value="${id}"${filter.result === id ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
      <label>Desde (AAAA‑MM‑DD)<input name="from" maxlength="10" value="${value('from')}" autocomplete="off" placeholder="2026-12-01"></label>
      <label>Até (AAAA‑MM‑DD)<input name="to" maxlength="10" value="${value('to')}" autocomplete="off"></label>
      <label>Correlação (id inteiro ou os 8 primeiros)<input name="correlation" maxlength="36" value="${value('correlation')}" autocomplete="off" spellcheck="false"></label>
      <button>Filtrar</button></form>
    <div class="table-scroll" role="region" aria-label="Eventos da trilha" tabindex="0"><table class="privacy-table"><caption>Mais recentes primeiro, ${data.rows.length} nesta página</caption><thead><tr><th scope="col">Quando</th><th scope="col">Ação</th><th scope="col">Conta</th><th scope="col">Alvo</th><th scope="col">Resultado</th><th scope="col">Correlação</th><th scope="col">Rede</th></tr></thead>
      <tbody>${data.rows.map(row => `<tr><td class="nw"><time datetime="${row.at.toISOString()}">${esc(dateText(row.at))}</time></td><td class="nw">${esc(row.action)}</td>
        <td class="nw">${row.actor_id ? short(row.actor_id) : 'sistema'}</td><td class="nw">${row.target_kind ? `${esc(row.target_kind)} ${/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(row.target_ref ?? '') ? short(row.target_ref as string) : `<code>${esc(row.target_ref ?? '')}</code>`}` : '-'}</td>
        <td class="nw">${esc(resultLabels[row.result] ?? row.result)}</td><td class="nw">${row.correlation_id ? short(row.correlation_id) : '-'}</td><td class="nw">${esc(row.ip_prefix ?? '-')}</td></tr>`).join('')
    || '<tr><td colspan="7">Nenhum evento para este filtro.</td></tr>'}</tbody></table></div>
    ${data.next ? `<p><a href="/settings/privacy/audit?${esc(query(data.next))}" rel="next">Próxima página</a></p>` : ''}</main>`);
}
