import { dateText } from './account-views.ts';
import type { Access } from './auth.ts';
import type { QueueRow } from './privacy.ts';
import { attentionOf, daysLeft, requestKinds, requestStatuses } from './privacy.ts';
import { aiPolicySection } from './integration-views.ts';
import type { AiPolicy } from './integrations.ts';
import { brand, escapeHtml as esc, page } from './views.ts';
import type { WorkspaceNotice } from './incident-notices.ts';
import { noticeCategoryText } from './incident-notices.ts';
import { categoryLabels, severityLabels } from './incidents.ts';
import { maxRetentionDays, minRetentionDays, retentionGraceDays, type PanelData, type PanelReport, type Policy, type WorkspaceTrailRow } from './workspace-policy.ts';

// Telas do painel do controlador do workspace (LGPD, seção 9), do aviso de retenção e do bloqueio por 2FA obrigatória.
// Todo texto dinâmico passa por escape; sem script nem estilo inline (CSP).
const time = (date: Date) => `<time datetime="${date.toISOString()}">${esc(dateText(date))}</time>`;

// Texto único sobre poderes e limites (itens LGPD-076, 078 e 136). Usado no painel, na central de privacidade e conferido por teste
// contra o que o código realmente permite (tests/workspace-policy.test.ts). Mudar o código muda este texto.
export function powersSection(level: 'h2' | 'h3' = 'h2', id = 'powers') {
  return `<section class="privacy-zone" id="${id}" aria-labelledby="${id}-title">
      <${level} id="${id}-title">Poderes do administrador e limites de privacidade</${level}>
      <p>Num workspace de empresa ou equipe, quem trata os dados das conversas é a organização (a controladora). O TalkByte presta o serviço como operador. Este quadro diz, sem rodeios, o que cada papel consegue ver e fazer.</p>
      <div class="table-scroll" role="region" aria-label="Poderes por papel" tabindex="0"><table class="privacy-table powers-table"><caption>O que cada papel pode</caption>
        <thead><tr><th scope="col">Papel</th><th scope="col">Pode</th><th scope="col">Não pode</th></tr></thead><tbody>
        <tr><th scope="row">Dono do workspace</th><td>Ler os canais e threads (como qualquer membro), convidar, mudar papéis, remover pessoas, definir retenção de mensagens, exigir 2FA, definir quais provedores e modelos de IA valem no workspace, exportar os dados do workspace, responder pedidos LGPD do workspace e ver a trilha do workspace.</td>
          <td>Ler mensagens diretas de outras pessoas, apagar ou editar mensagens alheias, ver e-mail, senha, sessões ou dispositivos de outros membros, ver quem exatamente está sem 2FA, ler outros workspaces ou comunidades.</td></tr>
        <tr><th scope="row">Administrador</th><td>Criar canais, convidar e remover membros e convidados, e mudar o papel deles.</td>
          <td>Tudo o que o dono não pode, e ainda: promover alguém a administrador, mexer em outro administrador, definir retenção ou 2FA, exportar o workspace, ver a trilha ou os pedidos LGPD.</td></tr>
        <tr><th scope="row">Membro e convidado</th><td>Ler os canais; o membro também escreve. Cada pessoa edita e apaga só as próprias mensagens.</td><td>Gerenciar pessoas ou políticas do workspace.</td></tr>
        <tr><th scope="row">Equipe da CEZBYTE</th><td>Operar a plataforma. Responsáveis de privacidade veem só metadados da trilha (quem, o quê, quando) e o texto das solicitações de titulares.</td>
          <td>Ler mensagens de canais, mensagens diretas ou salas de comunidade: não existe tela, rota nem função para isso no TalkByte.</td></tr>
        </tbody></table></div>
      <p><strong>Mensagens diretas</strong> são privadas entre as duas pessoas: nem o dono, nem administradores, nem a retenção do workspace alcançam essas conversas. <strong>Canais</strong> são abertos a todos os membros e, por isso, também ao dono. Se algum dia houver acesso excepcional, ele exigirá justificativa e deixará trilha, e este texto será atualizado antes.</p>
      <p>Esta descrição segue o código e está sujeita à validação jurídica da CEZBYTE; contratos entre a organização e a CEZBYTE podem acrescentar regras.</p>
    </section>`;
}

const kindLabel = (row: QueueRow) => requestKinds[row.kind];
const deadline = (row: Pick<QueueRow, 'due' | 'closed'>) => {
  const state = attentionOf(row);
  if (state === 'done') return '<span>Encerrada</span>';
  const left = daysLeft(row.due);
  if (state === 'overdue') return `<strong class="late">VENCIDA há ${Math.abs(left)} dia(s)</strong>`;
  return state === 'soon' ? `<strong class="late">Vence em ${Math.max(left, 0)} dia(s)</strong>` : `<span>Vence em ${left} dias</span>`;
};

const actionLabels: Record<string, string> = {
  'invite.create': 'Convite criado', 'invite.accept': 'Convite aceito', 'invite.revoke': 'Convite revogado',
  'member.role_administrator': 'Papel alterado para administrador', 'member.role_member': 'Papel alterado para membro', 'member.role_guest': 'Papel alterado para convidado',
  'member.remove': 'Pessoa removida', 'member.leave': 'Pessoa saiu', 'channel.create': 'Canal criado',
  'workspace.retention': 'Retenção alterada', 'workspace.twofactor_policy': 'Política de 2FA alterada', 'workspace.export': 'Exportação gerada',
  'workspace.export_failure': 'Exportação negada', 'member.expire': 'Acesso de convidado encerrado por validade', 'member.guest_expiry': 'Validade de convidado alterada', 'workspace.trail_view': 'Trilha consultada', 'device.pair': 'Dispositivo pareado', 'device.revoke': 'Dispositivo revogado', 'device_link.redeem': 'Aparelho pediu ligação', 'device_link.approve': 'Aparelho ligado', 'device_link.deny': 'Ligação de aparelho recusada', 'device_link.revoke': 'Aparelho ligado revogado',
  'workspace.ai_policy': 'Política de IA alterada', 'integration.permission': 'Permissões de dispositivo alteradas', 'integration.pause': 'Dispositivo desativado', 'integration.resume': 'Dispositivo reativado'
};
const resultLabels: Record<string, string> = { ok: 'Concluído', denied: 'Negado', failed: 'Falhou' };
const privacyAction = (action: string) => action.startsWith('privacy.') ? 'Solicitação LGPD: ' + action.slice(8) : undefined;
const shortId = (id: string) => `<code title="${esc(id)}">${esc(id.slice(0, 8))}</code>`;

export type Flash = { area?: 'retention' | 'twofactor' | 'export' | 'ai'; notice?: string; error?: string };
export type PanelView = { access: Access; revision: string; policy: Policy; counts: PanelData; requests: QueueRow[];
  trail: { rows: WorkspaceTrailRow[]; next?: string }; ownerHasTwoFactor: boolean; flash?: Flash;
  aiPolicy: AiPolicy; notices: WorkspaceNotice[]; incidents?: { open: number; overdue: number; soon: number }; report: PanelReport };

const reauth = (area: string) => `<label>Sua senha<input type="password" name="password" required maxlength="128" autocomplete="current-password"></label>
        <label>Código da verificação em duas etapas (se a sua conta usa)<input name="code" inputmode="numeric" maxlength="24" autocomplete="one-time-code" spellcheck="false" aria-describedby="${area}-code-help"></label>
        <small id="${area}-code-help">Sem 2FA ativa na sua conta, deixe o código em branco.</small>`;

const roleNames = { owner: 'Dono', administrator: 'Administradores', member: 'Membros', guest: 'Convidados' } as const;
function reportTable(report: PanelReport) {
  const requests = Object.entries(report.requestsByStatus);
  return `<div class="table-scroll" role="region" aria-label="Relatório do workspace" tabindex="0"><table class="privacy-table"><caption>Contagens atuais</caption>
    <thead><tr><th scope="col">Indicador</th><th scope="col">Valor</th></tr></thead><tbody>
    ${(Object.keys(roleNames) as (keyof typeof roleNames)[]).map(role => `<tr><th scope="row">${roleNames[role]}</th><td>${report.roles[role]}</td></tr>`).join('')}
    <tr><th scope="row">Pessoas com 2FA ativa</th><td>${report.twoFactorActive}</td></tr><tr><th scope="row">Pessoas sem 2FA</th><td>${report.twoFactorInactive}</td></tr>
    <tr><th scope="row">Convites abertos</th><td>${report.openInvites}</td></tr>
    <tr><th scope="row">Convidados com validade</th><td>${report.guestsWithExpiry} (${report.guestsExpiringIn7Days} vencem em até 7 dias)</td></tr>
    <tr><th scope="row">Pedidos LGPD por situação</th><td>${requests.length ? requests.map(([status, total]) => `${esc(requestStatuses[status as keyof typeof requestStatuses] ?? status)}: ${total}`).join('; ') : 'nenhum'}</td></tr>
    <tr><th scope="row">Incidentes abertos do workspace</th><td>${report.openIncidents}</td></tr><tr><th scope="row">Avisos da CEZBYTE sem ciência</th><td>${report.unacknowledgedNotices}</td></tr></tbody></table></div>`;
}

function noticesTable(notices: WorkspaceNotice[], query: string) {
  if (!notices.length) return '<p>Nenhum aviso da CEZBYTE sobre incidentes da plataforma.</p>';
  // Lista (não tabela): cabe em 390 px sem rolagem lateral e mantém o botão de ciência à vista.
  return `<h3 id="notices-title">Avisos da CEZBYTE sobre incidentes que afetam este workspace</h3>
    <ul class="notice-list" aria-labelledby="notices-title">${notices.map(item => `<li>
      <p><strong class="nw">${esc(item.code)}</strong> · ${item.status === 'closed' ? 'Encerrado' : 'Aberto'} · ${esc(item.title)}</p>
      <p>${esc(categoryLabels[item.category])}; gravidade ${esc(severityLabels[item.severity].toLowerCase())}; dados: ${esc(noticeCategoryText(item.data_categories))}.</p>
      <p class="wrap">${esc(item.message)}</p>
      <p><small>Avisado em ${time(item.flagged_at)}</small></p>
      ${item.acknowledged_at ? `<p>Ciência registrada em ${time(item.acknowledged_at)}.</p>` : `<p>${item.overdue ? '<strong class="late">Prazo de ciência vencido</strong>' : 'Prazo de ciência de referência'}: ${time(item.ack_due_at)}</p>
        <form method="post" action="/workspace-privacy/notices/${esc(item.code)}/ack${query}"><button>Registrar ciência</button></form>`}</li>`).join('')}</ul>`;
}

export function workspacePrivacyPage(view: PanelView) {
  const { access, policy, counts, flash } = view;
  const query = `?workspace=${access.workspace_id}&amp;v=${view.revision}`;
  const area = (name: NonNullable<Flash['area']>) => flash?.area === name && flash.error ? `<p id="${name}-error" class="error" role="alert">${esc(flash.error)}</p>` : '';
  const describedBy = (name: NonNullable<Flash['area']>) => flash?.area === name && flash.error ? ` aria-describedby="${name}-error"` : '';
  const retention = policy.retentionDays === null ? '<p>Hoje: <strong>manter para sempre</strong> (padrão).</p>'
    : `<p>Hoje: apagar mensagens com mais de <strong>${policy.retentionDays} dias</strong>${policy.retentionFrom && policy.retentionFrom.getTime() > Date.now()
      ? `, a partir de ${time(policy.retentionFrom)} (os membros já foram avisados)` : policy.retentionFrom ? `, em vigor desde ${time(policy.retentionFrom)}` : ''}.</p>`;
  const requests = view.requests.length ? `<div class="table-scroll" role="region" aria-label="Solicitações LGPD do workspace" tabindex="0"><table class="privacy-table"><caption>Pedidos de pessoas deste workspace, os mais urgentes primeiro</caption>
      <thead><tr><th scope="col">Protocolo</th><th scope="col">Quem pediu</th><th scope="col">Tipo</th><th scope="col">Situação</th><th scope="col">Prazo</th></tr></thead>
      <tbody>${view.requests.map(row => `<tr><th scope="row" class="nw"><a href="/settings/privacy/queue/${esc(row.protocol)}">${esc(row.protocol)}</a></th><td>${esc(row.requester ?? 'Conta removida')}</td><td>${esc(kindLabel(row))}</td>
        <td class="nw">${esc(requestStatuses[row.status])}</td><td class="nw">${deadline(row)}</td></tr>`).join('')}</tbody></table></div>`
    : '<p>Nenhum pedido de titular chegou para este workspace.</p>';
  const trailQuery = (cursor: string) => `${query}&amp;cursor=${esc(cursor)}#trail`;
  return page('Privacidade do workspace', `<main id="main-content" class="access-panel settings privacy" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="/?workspace=${access.workspace_id}">Voltar ao workspace</a> <a href="/settings/privacy">Central de privacidade</a></nav></header>
    <h1>Privacidade do workspace</h1>
    <p>${esc(access.workspace_name)} · você é o dono e, para as pessoas deste workspace, o controlador dos dados das conversas. As decisões abaixo exigem sua senha${view.ownerHasTwoFactor ? ' e o código da verificação em duas etapas' : ''} e ficam na trilha.</p>
    ${flash?.notice ? `<p role="status" class="notice">${esc(flash.notice)}</p>` : ''}
    <section class="privacy-zone" id="overview" aria-labelledby="overview-title"><h2 id="overview-title">Visão geral</h2>
      <dl class="facts"><dt>Pessoas</dt><dd>${counts.members}</dd><dt>Canais</dt><dd>${counts.channels}</dd><dt>Mensagens de canal guardadas</dt><dd>${counts.messages}</dd>
        <dt>Sem 2FA (sem o dono)</dt><dd>${counts.withoutTwoFactor}</dd></dl>
      <p>Identificador deste workspace (para falar com a CEZBYTE sobre incidentes ou pedidos): <code>${esc(access.workspace_id)}</code></p></section>

    <section class="privacy-zone" id="incidents" aria-labelledby="incidents-title"><h2 id="incidents-title">Incidentes e avisos</h2>
      <p>Como dono, você é o controlador: registra aqui os incidentes que afetem este workspace e decide o que comunicar à ANPD e aos titulares. Quando a CEZBYTE (operadora) informa que um incidente da plataforma afeta este workspace, o aviso aparece abaixo e você registra a ciência dentro do prazo de referência (PENDENTE_DE_VALIDACAO pelo jurídico).</p>
      <p><a href="/workspace-privacy/incidents${query}">Registro de incidentes do workspace</a> · ${view.incidents ? `${view.incidents.open} aberto(s)${view.incidents.overdue ? `, <strong class="late">${view.incidents.overdue} prazo(s) vencido(s)</strong>` : ''}` : 'nenhum'}</p>
      ${noticesTable(view.notices, query)}</section>

    <section class="privacy-zone" id="report" aria-labelledby="report-title"><h2 id="report-title">Relatório do painel</h2>
      <p>Só contagens deste workspace, sem nomes, e-mails nem conteúdo.</p>
      ${reportTable(view.report)}
      <p><a href="/workspace-privacy/report${query}">Baixar o relatório (JSON)</a></p></section>

    <section class="privacy-zone" id="requests" aria-labelledby="requests-title"><h2 id="requests-title">Pedidos LGPD do workspace</h2>
      <p>Quando alguém pede acesso, correção ou exclusão de dados tratados aqui, o pedido chega a você. Responda dentro do prazo; abra o protocolo para decidir.</p>${requests}</section>

    <section class="privacy-zone" id="retention" aria-labelledby="retention-title"><h2 id="retention-title">Retenção de mensagens</h2>
      ${retention}
      <p>Opcional. Ao definir um prazo, o TalkByte apaga o texto de mensagens de canal e de respostas de thread mais antigas que ele, de forma definitiva, e registra a exclusão. Mensagens diretas não são afetadas. Todos os membros veem um aviso no workspace e a regra só começa a valer ${retentionGraceDays} dias depois, sempre que ficar mais rígida. Prazo legal ou contratual mínimo é responsabilidade da organização (validação jurídica pendente).</p>
      ${area('retention')}
      <form method="post" action="/workspace-privacy/retention${query}">
        <label>Apagar mensagens com mais de (dias, de ${minRetentionDays} a ${maxRetentionDays})<input name="days" type="number" min="${minRetentionDays}" max="${maxRetentionDays}" inputmode="numeric" value="${policy.retentionDays ?? ''}" aria-describedby="days-help"${describedBy('retention')}></label>
        <small id="days-help">Em branco: manter para sempre (padrão).</small>
        ${reauth('retention')}
        <button data-confirm="Salvar a retenção? Mensagens mais antigas que o prazo serão apagadas de forma definitiva depois do aviso de ${retentionGraceDays} dias.">Salvar retenção</button></form></section>

    <section class="privacy-zone" id="twofactor" aria-labelledby="twofactor-title"><h2 id="twofactor-title">Verificação em duas etapas</h2>
      <p>Hoje: <strong>${policy.requireTwoFactor ? 'obrigatória para membros e administradores' : 'opcional'}</strong>. ${policy.requireTwoFactor ? `${counts.withoutTwoFactor} pessoa(s) ainda sem 2FA veem um aviso e não acessam o workspace até ativar.` : ''}</p>
      <p>Ao exigir, quem ainda não tem 2FA vê um aviso, perde as conexões abertas e só volta depois de ativar em Configurações. Você, como dono, nunca fica trancado fora${view.ownerHasTwoFactor ? '' : '; mesmo assim, ative a sua 2FA'}.</p>
      ${area('twofactor')}
      <form method="post" action="/workspace-privacy/two-factor${query}">
        <fieldset><legend>Política</legend>
          <label class="choice"><input type="radio" name="mode" value="off"${policy.requireTwoFactor ? '' : ' checked'}> Opcional (padrão)</label>
          <label class="choice"><input type="radio" name="mode" value="on"${policy.requireTwoFactor ? ' checked' : ''}> Obrigatória para membros e administradores</label></fieldset>
        ${reauth('twofactor')}
        <button${describedBy('twofactor')}>Salvar política</button></form></section>

    ${aiPolicySection(view.aiPolicy, query, reauth('ai'), flash?.area === 'ai' && flash.error ? flash.error : '')}

    <section class="privacy-zone" id="export" aria-labelledby="export-title"><h2 id="export-title">Exportar os dados do workspace</h2>
      <p>Arquivo JSON com canais, mensagens de canal e respostas de thread ainda existentes e a lista de pessoas (apelido, usuário e papel). Não inclui mensagens diretas, e-mails, senhas, sessões, dispositivos, convites, pedidos de titulares nem dados de outros workspaces. Limite de 3 exportações por hora.</p>
      ${area('export')}
      <form method="post" action="/workspace-privacy/export${query}">
        ${reauth('export')}
        <button${describedBy('export')}>Baixar dados do workspace</button></form></section>

    <section class="privacy-zone" id="trail" aria-labelledby="trail-title"><h2 id="trail-title">Trilha do workspace</h2>
      <p>Convites, papéis, remoções, canais, dispositivos, mudanças de política, exportações e pedidos LGPD deste workspace. Só quem fez, o quê, sobre quê e quando: nunca o conteúdo de mensagens, e-mails nem endereços de rede. Consultar esta trilha também fica registrado.</p>
      <div class="table-scroll" role="region" aria-label="Eventos do workspace" tabindex="0"><table class="privacy-table"><caption>Mais recentes primeiro, ${view.trail.rows.length} nesta página</caption>
        <thead><tr><th scope="col">Quando</th><th scope="col">O quê</th><th scope="col">Quem</th><th scope="col">Alvo</th><th scope="col">Resultado</th></tr></thead>
        <tbody>${view.trail.rows.map(row => `<tr><td class="nw"><time datetime="${row.at.toISOString()}">${esc(dateText(row.at))}</time></td>
          <td>${esc(actionLabels[row.action] ?? privacyAction(row.action) ?? row.action)}</td><td>${row.actor_id ? `${esc(row.actor_name ?? 'Conta removida')} ${shortId(row.actor_id)}` : 'sistema'}</td>
          <td class="nw">${row.target_kind ? `${esc(row.target_kind)} ${/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(row.target_ref ?? '') ? shortId(row.target_ref as string) : `<code>${esc(row.target_ref ?? '')}</code>`}` : '-'}</td>
          <td class="nw">${esc(resultLabels[row.result] ?? row.result)}</td></tr>`).join('') || '<tr><td colspan="5">Nenhum evento ainda.</td></tr>'}</tbody></table></div>
      ${view.trail.next ? `<p><a href="/workspace-privacy${trailQuery(view.trail.next)}" rel="next">Próxima página</a></p>` : ''}</section>

    ${powersSection()}
  </main>`);
}

export function twoFactorBlockedPage(access: Pick<Access, 'workspace_name' | 'workspace_id'>, revision: string) {
  return page('Verificação em duas etapas obrigatória', `<main id="main-content" class="access-panel settings" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="/workspaces">Workspaces</a> <a href="/settings">Configurações</a></nav></header>
    <h1>Verificação em duas etapas obrigatória</h1>
    <p role="alert" class="error">O workspace <strong>${esc(access.workspace_name)}</strong> exige a verificação em duas etapas, e a sua conta ainda não a ativou. Enquanto isso você não lê nem envia mensagens aqui.</p>
    <p>Ative em <a href="/settings#security">Configurações, Segurança</a>. Assim que a confirmação terminar, volte a este workspace: o acesso é liberado na hora, sem novo convite. Se preferir, troque de workspace ou saia deste.</p>
    <p><a href="/workspaces">Escolher outro workspace</a></p>
    <form action="/workspaces/leave?workspace=${access.workspace_id}&amp;v=${revision}" method="post" data-confirm="Sair deste workspace? Você precisará de outro convite para voltar.">
      <button class="secondary">Sair deste workspace</button></form>
  </main>`);
}
