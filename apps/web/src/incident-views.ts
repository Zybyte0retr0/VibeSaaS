import { dateText } from './account-views.ts';
import {
  categoryLabels, containmentLabels, dataCategoryLabels, eventLabels, noticeAttention, noticeBusinessDays, riskCriteria, severityLabels,
  type Attention, type IncidentEvent, type IncidentRow, type Notice
} from './incidents.ts';
import { incidentCategories, incidentDataCategories, incidentSeverities } from './incident-migration.ts';
import type { FlaggedRow } from './incident-notices.ts';
import { brand, escapeHtml as esc, page } from './views.ts';

// Páginas do registro de incidentes (só responsáveis de privacidade com 2FA). Todo texto dinâmico passa por escape; sem script nem estilo inline.
const time = (date: Date) => `<time datetime="${date.toISOString()}">${esc(dateText(date))}</time>`;
const maybe = (date: Date | null) => date ? time(date) : '<span>sem registro</span>';
const options = (items: readonly string[], labels: Record<string, string>, selected = '') =>
  items.map(item => `<option value="${esc(item)}"${item === selected ? ' selected' : ''}>${esc(labels[item] ?? item)}</option>`).join('');
const noticeName = (which: Notice) => which === 'anpd' ? 'ANPD' : 'Titulares';
const attentionText = (state: Attention, due: Date, row: IncidentRow, which: Notice) => {
  const decision = row[`${which}_decision`];
  if (state === 'done') return decision === 'dont_notify' ? '<span>Decidido: não comunicar</span>' : row.status === 'closed' && !row[`${which}_communicated_at`] ? '<span>Encerrado</span>' : '<span>Comunicado</span>';
  const what = decision === 'notify' ? 'comunicação a fazer' : 'decisão pendente';
  if (state === 'overdue') return `<strong class="late">VENCIDO (${esc(what)}) desde ${time(due)}</strong>`;
  return state === 'soon' ? `<strong class="late">Vence em até 1 dia (${esc(what)}): ${time(due)}</strong>` : `<span>${esc(what)}, prazo de referência ${time(due)}</span>`;
};
const statusCell = (row: IncidentRow) => row.status === 'closed' ? 'Encerrado' : 'Aberto';
// Escopo das telas: plataforma (responsáveis) ou workspace (dono). As ações usam o mesmo caminho base e, no workspace, o mesmo
// workspace e versão de acesso do painel (query), que o servidor confere de novo.
export type ViewScope = { base: string; query: string; listNav: string; workspaceName?: string };
export const platformScope: ViewScope = { base: '/settings/privacy/incidents', query: '', listNav: '<nav aria-label="Navegação"><a href="/settings/privacy">Central de privacidade</a></nav>' };
const url = (scope: ViewScope, path = '', extra = '') => `${scope.base}${path}${scope.query}${extra ? (scope.query ? '&amp;' : '?') + extra : ''}`;
const pending = 'PENDENTE_DE_VALIDACAO';

export function incidentListPage(rows: IncidentRow[], all: boolean, error = '', scope: ViewScope = platformScope) {
  return page('Incidentes', `<main id="main-content" class="access-panel settings privacy" tabindex="-1">
    <header>${brand}${scope.listNav}</header>
    <h1>${scope.workspaceName ? 'Incidentes do workspace' : 'Registro de incidentes'}</h1>
    ${scope.workspaceName ? `<p>Registro do workspace <strong>${esc(scope.workspaceName)}</strong>, só seu: como dono, você é o controlador e decide o que comunicar à ANPD e aos titulares. A CEZBYTE (operadora) não vê este registro.</p>` : ''}<p>Incidentes de segurança que possam envolver dados pessoais. O registro guarda categorias de dados e quantidades, <strong>nunca nomes, <span class="nw">e-mails</span> ou conteúdo de conversas</strong>. A linha do tempo não se altera e o registro é guardado por no mínimo 5 anos (${pending} pelo jurídico).</p>
    ${error ? `<p role="alert" class="error">${esc(error)}</p>` : ''}
    <section class="privacy-zone" aria-labelledby="open-title"><h2 id="open-title">Abrir incidente</h2>
      <form method="post" action="${url(scope)}">
        <label>Título (3 a 120 caracteres)<input name="title" required minlength="3" maxlength="120" autocomplete="off"></label>
        <label>Resumo do que se sabe, sem dados pessoais (10 a 2000 caracteres)<textarea name="summary" rows="4" required minlength="10" maxlength="2000"></textarea></label>
        <label>Tipo<select name="category" required>${options(incidentCategories, categoryLabels)}</select></label>
        <label>Gravidade inicial<select name="severity" required>${options(incidentSeverities, severityLabels, 'medium')}</select></label>
        <label>Quando a equipe tomou ciência (AAAA‑MM‑DD HH:MM, horário de Brasília; em branco = agora)<input name="detected" maxlength="16" autocomplete="off" placeholder="2026-12-16 09:30"></label>
        <label>Quando ocorreu, se souber (mesmo formato)<input name="occurred" maxlength="16" autocomplete="off"></label>
        <p class="hint">Os prazos de comunicação (referência de ${noticeBusinessDays()} dias úteis a partir da ciência, ${pending}) são calculados na abertura e não mudam depois.</p>
        <button>Abrir incidente</button>
      </form></section>
    <section class="privacy-zone" aria-labelledby="list-title"><h2 id="list-title">${all ? 'Todos os incidentes' : 'Incidentes abertos'}</h2>
      <p><a href="${all ? url(scope) : url(scope, '', 'all=1')}">${all ? 'Só abertos' : 'Ver todos, inclusive encerrados'}</a></p>
      <table class="privacy-table"><caption>Mais recentes primeiro</caption><thead><tr><th scope="col">Código</th><th scope="col">Título</th><th scope="col">Gravidade</th><th scope="col">Situação</th><th scope="col">Prazos</th></tr></thead>
      <tbody>${rows.map(row => {
    const states = (['anpd', 'holders'] as const).map(which => noticeAttention(row, which));
    const worst = states.includes('overdue') ? 'overdue' : states.includes('soon') ? 'soon' : states.includes('pending') ? 'pending' : 'done';
    return `<tr><th scope="row" class="nw"><a href="${url(scope, `/${row.code}`)}">${esc(row.code)}</a></th><td>${esc(row.title)}</td><td class="nw">${esc(severityLabels[row.severity])}</td>
        <td class="nw">${statusCell(row)}</td><td>${worst === 'overdue' ? '<strong class="late">Vencido</strong>' : worst === 'soon' ? '<strong class="late">Vence em até 1 dia</strong>' : worst === 'pending' ? 'No prazo' : 'Em dia'}</td></tr>`;
  }).join('') || '<tr><td colspan="5">Nenhum incidente registrado.</td></tr>'}</tbody></table></section></main>`);
}

const timeline = (events: IncidentEvent[]) => `<ol class="timeline">${events.map(event => `<li><div>${time(event.at)}: <strong>${esc(eventLabels[event.action] ?? event.action)}</strong>${event.value ? ` (${esc(event.value)})` : ''}${event.detail ? `<br><span class="wrap">${esc(event.detail)}</span>` : ''}</div></li>`).join('')}</ol>`;

function noticeSection(row: IncidentRow, which: Notice, open: boolean, scope: ViewScope) {
  const action = (verb: string) => url(scope, `/${row.code}/${verb}`);
  const decision = row[`${which}_decision`];
  const state = noticeAttention(row, which);
  const decided = decision ? `<p>Decisão: <strong>${decision === 'notify' ? 'comunicar' : 'não comunicar'}</strong> em ${maybe(row[`${which}_decided_at`])}.</p>${row[`${which}_reason`] ? `<p class="wrap">Justificativa: ${esc(row[`${which}_reason`] as string)}</p>` : ''}` : '<p>Sem decisão registrada.</p>';
  const done = row[`${which}_communicated_at`];
  return `<section class="privacy-zone" aria-labelledby="notice-${which}"><h3 id="notice-${which}">Comunicação: ${esc(noticeName(which))}</h3>
    <p>${attentionText(state, row[`${which}_due_at`], row, which)}</p>${decided}
    ${done ? `<p>Comunicado em ${time(done)}${row[`${which}_reference`] ? ` (referência: <code>${esc(row[`${which}_reference`] as string)}</code>)` : ''}.</p>` : ''}
    ${open && !done ? `<form method="post" action="${action('decide')}"><input type="hidden" name="notice" value="${which}">
      <label>Decisão<select name="decision" required><option value="notify"${decision === 'notify' ? ' selected' : ''}>Comunicar</option><option value="dont_notify"${decision === 'dont_notify' ? ' selected' : ''}>Não comunicar (exige justificativa)</option></select></label>
      <label>Justificativa (10 a 1500 caracteres; obrigatória para não comunicar)<textarea name="reason" rows="3" maxlength="1500"></textarea></label>
      <button class="secondary">Registrar decisão</button></form>` : ''}
    ${open && decision === 'notify' && !done ? `<form method="post" action="${action('communicated')}"><input type="hidden" name="notice" value="${which}">
      <label>Referência do envio (opcional, até 80 caracteres; sem dados pessoais)<input name="reference" maxlength="80" autocomplete="off"></label>
      <button class="secondary">Registrar que a comunicação foi feita</button></form>` : ''}</section>`;
}

export function incidentPage(view: { incident: IncidentRow; events: IncidentEvent[] }, error = '', flash = '', scope: ViewScope = platformScope, flagged?: FlaggedRow[]) {
  const row = view.incident;
  const open = row.status === 'open';
  const action = (verb: string) => url(scope, `/${row.code}/${verb}`);
  const checked = new Set(row.data_categories);
  return page('Incidente ' + row.code, `<main id="main-content" class="access-panel settings privacy" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="${url(scope)}">Incidentes</a></nav></header>
    <h1>Incidente <span class="nw">${esc(row.code)}</span></h1>
    ${flash ? `<p role="status" class="notice">${esc(flash)}</p>` : ''}${error ? `<p role="alert" class="error">${esc(error)}</p>` : ''}
    <dl class="facts"><dt>Título</dt><dd>${esc(row.title)}</dd><dt>Situação</dt><dd>${statusCell(row)}${row.closed_at ? ` em ${time(row.closed_at)}` : ''}</dd>
      <dt>Tipo</dt><dd>${esc(categoryLabels[row.category])}</dd><dt>Gravidade</dt><dd>${esc(severityLabels[row.severity])}</dd>
      <dt>Ciência da equipe</dt><dd>${time(row.detected_at)}</dd><dt>Ocorrência</dt><dd>${maybe(row.occurred_at)}</dd>
      <dt>Contenção</dt><dd>${esc(containmentLabels[row.containment])}</dd>
      <dt>Dados afetados</dt><dd>${row.data_categories.length ? esc(row.data_categories.map(item => dataCategoryLabels[item]).join('; ')) : 'ainda não informado'}</dd>
      <dt>Titulares afetados</dt><dd>${row.holders_count === null ? 'desconhecido' : `${row.holders_count} (${row.holders_basis === 'exact' ? 'número exato' : 'estimativa'})`}</dd>
      <dt>Risco</dt><dd>${row.risk_relevant === null ? 'ainda não avaliado' : row.risk_relevant ? 'avaliado como relevante' : 'avaliado como não relevante'}</dd></dl>
    <p class="wrap">${esc(row.summary)}</p>
    ${row.lessons ? `<h2>Lições aprendidas</h2><p class="wrap">${esc(row.lessons)}</p>` : ''}
    <section class="privacy-zone" aria-labelledby="deadlines"><h2 id="deadlines">Prazos e comunicações</h2>
      <p class="hint">Referência de ${noticeBusinessDays()} dias úteis a partir da ciência (sábados e domingos fora; feriados não entram na conta). Conferir o texto da Resolução CD/ANPD nº 15/2024: ${pending}.</p>
      ${noticeSection(row, 'anpd', open, scope)}${noticeSection(row, 'holders', open, scope)}</section>
    ${open ? `<section class="privacy-zone" aria-labelledby="classify-title"><h2 id="classify-title">Classificação</h2>
      <form method="post" action="${action('classify')}"><label>Tipo<select name="category">${options(incidentCategories, categoryLabels, row.category)}</select></label>
        <label>Gravidade<select name="severity">${options(incidentSeverities, severityLabels, row.severity)}</select></label><button class="secondary">Salvar classificação</button></form></section>
    <section class="privacy-zone" aria-labelledby="impact-title"><h2 id="impact-title">Dados e titulares afetados</h2>
      <form method="post" action="${action('impact')}"><fieldset><legend>Categorias de dados</legend>${incidentDataCategories.map(item => `<label><input type="checkbox" name="categories" value="${item}"${checked.has(item) ? ' checked' : ''}> ${esc(dataCategoryLabels[item])}</label>`).join('')}</fieldset>
        <label>Quantidade de titulares (só o número)<input name="count" inputmode="numeric" maxlength="9" autocomplete="off" value="${row.holders_count ?? ''}"></label>
        <label>Base da contagem<select name="basis"><option value="unknown"${row.holders_basis === 'unknown' ? ' selected' : ''}>Desconhecida</option><option value="estimate"${row.holders_basis === 'estimate' ? ' selected' : ''}>Estimativa</option><option value="exact"${row.holders_basis === 'exact' ? ' selected' : ''}>Número exato</option></select></label>
        <button class="secondary">Salvar dados afetados</button></form></section>
    <section class="privacy-zone" aria-labelledby="risk-title"><h2 id="risk-title">Avaliação de risco</h2>
      <p>Critérios de referência da Resolução CD/ANPD nº 15/2024, descritos sem números (texto normativo: ${pending}). Marque os que se aplicam e conclua se há risco ou dano relevante aos titulares.</p>
      <form method="post" action="${action('risk')}"><fieldset><legend>Critérios que se aplicam</legend>${(Object.keys(riskCriteria) as (keyof typeof riskCriteria)[]).map(key => `<label><input type="checkbox" name="criteria" value="${key}"${row[key] ? ' checked' : ''}> ${esc(riskCriteria[key])}</label>`).join('')}</fieldset>
        <label>Conclusão<select name="relevant" required><option value="yes"${row.risk_relevant === true ? ' selected' : ''}>Risco ou dano relevante</option><option value="no"${row.risk_relevant === false ? ' selected' : ''}>Risco não relevante</option></select></label>
        <label>Fundamentação (10 a 1500 caracteres, sem dados pessoais)<textarea name="notes" rows="3" required minlength="10" maxlength="1500"></textarea></label>
        <button class="secondary">Registrar avaliação</button></form></section>
    <section class="privacy-zone" aria-labelledby="contain-title"><h2 id="contain-title">Contenção</h2>
      <form method="post" action="${action('containment')}"><label>Situação<select name="state">${options(Object.keys(containmentLabels), containmentLabels, row.containment)}</select></label>
        <label>O que foi feito (10 a 1500 caracteres)<textarea name="note" rows="3" required minlength="10" maxlength="1500"></textarea></label><button class="secondary">Registrar contenção</button></form></section>
    <section class="privacy-zone" aria-labelledby="note-title"><h2 id="note-title">Anotação</h2>
      <form method="post" action="${action('note')}"><label>Texto (3 a 1500 caracteres, sem dados pessoais)<textarea name="note" rows="3" required minlength="3" maxlength="1500"></textarea></label><button class="secondary">Acrescentar à linha do tempo</button></form></section>
    <section class="privacy-zone" aria-labelledby="close-title"><h2 id="close-title">Encerrar</h2>
      <p>Exige avaliação de risco, contenção concluída, decisão sobre as duas comunicações e, onde decidido comunicar, a comunicação registrada. Depois de encerrado, o incidente não muda.</p>
      <form method="post" action="${action('close')}"><label>Lições aprendidas (10 a 2000 caracteres)<textarea name="lessons" rows="4" required minlength="10" maxlength="2000"></textarea></label><button>Encerrar incidente</button></form></section>` : ''}
    <section class="privacy-zone" aria-labelledby="export-title"><h2 id="export-title">Exportar</h2>
      <p>Arquivo JSON do registro e da linha do tempo, para envio manual. A exportação também fica na linha do tempo.</p>
      <form method="post" action="${action('export')}"><button class="secondary">Baixar JSON</button></form></section>
    ${flagged ? flagSection(row, flagged, open, scope) : ''}
    <h2>Linha do tempo (imutável)</h2>${timeline(view.events)}</main>`);
}

// Modelo B: aviso aos workspaces (clientes controladores) afetados por um incidente da plataforma. Só aparece para os responsáveis.
function flagSection(row: IncidentRow, flagged: FlaggedRow[], open: boolean, scope: ViewScope) {
  const table = flagged.length ? `<div class="table-scroll" role="region" aria-label="Workspaces avisados" tabindex="0"><table class="privacy-table"><caption>Workspaces avisados e ciência dos donos</caption>
      <thead><tr><th scope="col">Workspace</th><th scope="col">Avisado em</th><th scope="col">Prazo de ciência</th><th scope="col">Ciência</th></tr></thead>
      <tbody>${flagged.map(item => `<tr><th scope="row"><code class="wrap">${esc(item.workspace_id)}</code></th><td class="nw">${time(item.flagged_at)}</td><td class="nw">${time(item.ack_due_at)}</td>
        <td class="nw">${item.acknowledged_at ? time(item.acknowledged_at) : item.ack_due_at.getTime() < Date.now() ? '<strong class="late">Sem ciência (prazo vencido)</strong>' : 'Aguardando'}</td></tr>`).join('')}</tbody></table></div>` : '<p>Nenhum workspace avisado.</p>';
  return `<section class="privacy-zone" aria-labelledby="flag-title"><h2 id="flag-title">Workspaces afetados (aviso ao controlador cliente)</h2>
    <p>Nos workspaces de empresa, o dono é o controlador e a CEZBYTE a operadora. Informe os identificadores dos workspaces afetados (cada dono vê o identificador no painel de privacidade do workspace). O dono recebe um aviso com a mensagem abaixo, vê tipo, gravidade e categorias de dados, e registra a ciência dentro do prazo de referência. Ele não vê a linha do tempo interna nem outros workspaces.</p>
    ${table}
    ${open ? `<form method="post" action="${url(scope, `/${row.code}/workspaces`)}">
      <label>Identificadores dos workspaces (um por linha, até 50)<textarea name="workspaces" rows="3" required maxlength="3000" spellcheck="false" autocomplete="off"></textarea></label>
      <label>Mensagem ao dono (10 a 1500 caracteres, sem dados pessoais)<textarea name="message" rows="3" required minlength="10" maxlength="1500"></textarea></label>
      <button class="secondary">Avisar donos dos workspaces</button></form>` : ''}</section>`;
}
