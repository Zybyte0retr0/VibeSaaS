import { browserStorage, cookieInventory } from './cookies.ts';
import { representativeSteps } from './representatives.ts';
import { dateText } from './account-views.ts';
import type { NoticeSummary } from './incident-notices.ts';
import { brand, escapeHtml as esc, page } from './views.ts';
import { powersSection } from './workspace-policy-views.ts';
import {
  attentionOf, consentPurposes, daysLeft, legalKinds, requestDays, requestKinds, requestStatuses,
  type ConsentRow, type EventView, type LegalRow, type Overview, type Preference, type QueueRow, type RequestView, type SessionRow
} from './privacy.ts';

// Páginas da central de privacidade (LGPD). Todo texto dinâmico passa por escape; sem script nem estilo inline (CSP).
const time = (date: Date) => `<time datetime="${date.toISOString()}">${esc(dateText(date))}</time>`;
const maybeTime = (date: Date | null) => date ? time(date) : '<span>sem registro</span>';
const statusLabel = (status: keyof typeof requestStatuses) => requestStatuses[status];
const kindOptions = Object.entries(requestKinds).map(([id, label]) => `<option value="${id}">${esc(label)}</option>`).join('');
const roleLabels: Record<string, string> = { holder: 'Titular', public: 'Titular (canal público)', officer: 'Responsável de privacidade', controller: 'Dono do workspace', system: 'Sistema' };
const actionLabels: Record<string, string> = { opened: 'Solicitação aberta', status: 'Situação alterada', assigned: 'Responsável definido', answered: 'Resposta registrada', escalated: 'Escalada', withdrawn: 'Cancelada',
  blocked: 'Tratamento bloqueado', released: 'Tratamento liberado' };

const deadline = (view: Pick<RequestView, 'due' | 'closed'>) => {
  const state = attentionOf(view);
  if (state === 'done') return '<span>Encerrada</span>';
  const left = daysLeft(view.due);
  if (state === 'overdue') return `<strong class="late">VENCIDA há ${Math.abs(left)} dia(s)</strong>`;
  return state === 'soon' ? `<strong class="late">Vence em ${Math.max(left, 0)} dia(s)</strong>` : `<span>Vence em ${left} dias</span>`;
};
const timeline = (events: EventView[]) => `<ol class="timeline">${events.map(event => `<li>${time(event.at)}: ${esc(actionLabels[event.action] ?? event.action)}${event.status ? ` (${esc(statusLabel(event.status))})` : ''} · ${esc(roleLabels[event.role] ?? event.role)}</li>`).join('')}</ol>`;
const fieldsView = (view: RequestView) => `<dl class="facts">
  <dt>Protocolo</dt><dd><code>${esc(view.protocol)}</code></dd>
  <dt>Tipo</dt><dd>${esc(requestKinds[view.kind])}</dd>
  <dt>Situação</dt><dd>${esc(statusLabel(view.status))}</dd>
  <dt>Recebida em</dt><dd>${time(view.received)}</dd>
  <dt>Prazo da resposta</dt><dd>${time(view.due)} · ${deadline(view)}</dd>
  ${view.workspace ? `<dt>Workspace</dt><dd>${esc(view.workspace)}</dd>` : ''}
  ${view.detail ? `<dt>Detalhe informado</dt><dd class="wrap">${esc(view.detail)}</dd>` : ''}
</dl>${view.response ? `<h4>Resposta</h4><p class="wrap">${esc(view.response)}</p>${view.responded ? `<p class="hint">Registrada em ${time(view.responded)}.</p>` : ''}` : ''}`;

export type Center = {
  overview: Overview; preferences: Preference[]; history: ConsentRow[]; sessions: SessionRow[]; requests: RequestView[];
  workspaces: { id: string; name: string }[]; legal: { current: LegalRow[]; history: LegalRow[] }; ownerRequests: QueueRow[];
  officer?: { overdue: number; soon: number; open: number }; incidents?: { open: number; overdue: number; soon: number }; incidentNotices?: NoticeSummary[]; age?: { needed: boolean; minAge: number }; notice?: string; error?: string; opened?: string;
};

function representativeBlock() {
  return `<details><summary>Estou pedindo por outra pessoa (representante)</summary><ol>${representativeSteps.map(step => `<li>${esc(step)}</li>`).join('')}</ol></details>`;
}

export function privacyCenterPage(data: Center) {
  const { overview } = data;
  return page('Privacidade e segurança', `<main id="main-content" class="access-panel settings privacy" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="/settings">Configurações</a> <a href="/">Voltar ao workspace</a></nav></header>
    <h1>Privacidade e segurança</h1>
    <p>Aqui você consulta o que o TalkByte guarda sobre sua conta, controla autorizações opcionais, encerra sessões e exerce seus direitos da LGPD, sem custo e em qualquer plano.</p>
    ${data.notice ? `<p role="status" class="notice">${esc(data.notice)}</p>` : ''}
    ${data.error ? `<p role="alert" class="error">${esc(data.error)}</p>` : ''}
    ${overview.account.blocked_at ? `<section class="privacy-zone" aria-labelledby="block-notice"><h2 id="block-notice">Tratamento bloqueado a seu pedido</h2>
      <p>Desde ${time(overview.account.blocked_at)} o uso não essencial dos seus dados está suspenso (art. 18, IV da LGPD): seu perfil não aparece na busca, no perfil público nem no Feed, e você não publica. Nada foi apagado. Para liberar, abra uma solicitação.</p></section>` : ''}
    ${data.incidentNotices?.length ? `<section class="privacy-zone" aria-labelledby="notices-title"><h2 id="notices-title">Avisos de incidentes nos seus workspaces</h2>
      <p>A CEZBYTE informou que incidentes afetam workspaces em que você é o dono (controlador). Abra o painel para ler o aviso e registrar a ciência.</p>
      <ul>${data.incidentNotices.map(item => `<li><a href="/workspace-privacy?workspace=${esc(item.workspace_id)}#incidents">${esc(item.workspace_name)}</a>: ${item.pending} aviso(s) sem ciência${item.overdue ? `, <strong class="late">${item.overdue} com prazo vencido</strong>` : ''}</li>`).join('')}</ul></section>` : ''}
    ${data.age?.needed ? `<section class="privacy-zone" aria-labelledby="age-notice"><h2 id="age-notice">Confirmação de idade mínima</h2>
      <p>O TalkByte é para pessoas com pelo menos ${data.age.minAge} anos. Ainda não há uma declaração sua registrada. <a href="/age">Declarar agora</a> (leva um clique; o uso da conta não é bloqueado).</p></section>` : ''}
    ${data.officer ? `<section class="privacy-zone" aria-labelledby="officer-title"><h2 id="officer-title">Fila de solicitações LGPD</h2>
      <p>${data.officer.open} aberta(s), <strong${data.officer.overdue > 0 ? ' class="late"' : ''}>${data.officer.overdue} vencida(s)</strong>, ${data.officer.soon} vencendo em até 3 dias. <a href="/settings/privacy/queue">Abrir a fila</a></p>
      ${data.incidents ? `<p>Incidentes: ${data.incidents.open} aberto(s), <strong${data.incidents.overdue > 0 ? ' class="late"' : ''}>${data.incidents.overdue} comunicação(ões) vencida(s)</strong>, ${data.incidents.soon} vencendo em até 1 dia. <a href="/settings/privacy/incidents">Registro de incidentes</a></p>` : ''}
      <p><a href="/settings/privacy/audit">Trilha de auditoria</a> · <a href="/settings/privacy/audit/verify">Integridade da trilha</a> · <a href="/settings/privacy/emergency">Revogação emergencial</a></p></section>` : ''}
    <nav class="privacy-index" aria-label="Seções da central"><ul>
      <li><a href="#data">Meus dados</a></li><li><a href="#preferences">Preferências</a></li><li><a href="#history">Histórico</a></li>
      <li><a href="#sessions">Sessões</a></li><li><a href="#cookies">Cookies</a></li><li><a href="#requests">Solicitações</a></li><li><a href="#documents">Documentos</a></li><li><a href="#more">Exportar e excluir</a></li></ul></nav>

    <section class="privacy-zone" id="data" aria-labelledby="data-title">
      <h2 id="data-title">Meus dados</h2>
      <p>Sim, o TalkByte trata dados da sua conta para fornecer o serviço. Esta é a confirmação e o resumo do que está guardado:</p>
      <dl class="facts">
        <dt>E-mail</dt><dd>${esc(overview.account.email)}</dd><dt>Apelido</dt><dd>${esc(overview.account.name)}</dd>
        <dt>Nome de usuário</dt><dd>${esc(overview.account.username)}</dd><dt>Código público</dt><dd><code>${esc(overview.account.public_code)}</code></dd>
        <dt>Conta criada em</dt><dd>${maybeTime(overview.account.registered_at)}</dd>
      </dl>
      <table class="privacy-table"><caption>O que você produziu ou tem na conta</caption><thead><tr><th scope="col">Categoria</th><th scope="col">Quantidade</th></tr></thead>
        <tbody>${overview.counts.map(row => `<tr><th scope="row">${esc(row.label)}</th><td>${row.value}</td></tr>`).join('')}</tbody></table>
      <h3>Corrigir apelido e nome de usuário</h3>
      <form method="post" action="/settings/privacy/correct">
        <label>Apelido<input name="name" required maxlength="60" autocomplete="nickname" value="${esc(overview.account.name)}"></label>
        <label>Nome de usuário<input name="username" required maxlength="30" autocomplete="username" autocapitalize="none" spellcheck="false" value="${esc(overview.account.username)}"></label>
        <button>Salvar correção</button>
      </form>
      <p>O perfil de dev (apresentação, biografia, linguagens) se corrige em <a href="/posts/profile">Perfil de dev</a>. Para corrigir o e-mail ou outro dado, abra uma solicitação de correção abaixo.</p>
      <p><strong>Contas de empresa:</strong> mensagens e arquivos de um workspace corporativo são tratados por instrução da organização, que é a controladora desses dados. Para esses dados, abra a solicitação indicando o workspace: ela fica registrada e é encaminhada ao dono do workspace. Veja o que o dono e os administradores podem e não podem em <a href="#powers">Poderes do administrador e limites de privacidade</a>.</p>
      <p><strong>Leitura de conversas pela CEZBYTE:</strong> não existe no TalkByte tela, rota nem função para a equipe da CEZBYTE ler mensagens de canais, mensagens diretas ou salas de comunidade de que não participa. Conversas só aparecem a quem é participante ou membro autorizado, pelo papel que tem no workspace. Se um dia houver acesso excepcional, ele exigirá justificativa e deixará trilha, e este aviso será atualizado antes.</p>
      <p><strong>Agentes de SI:</strong> o texto de prompts e respostas é volátil por padrão. Ele só é guardado se você ligar o histórico de um chat de IA, por 7, 30 ou 90 dias, e você pode desligar e apagar quando quiser. Conectar um agente não libera conversas, projetos nem arquivos para ele; o que cada dispositivo pode fazer é aprovado por você no Bridge.</p>
    </section>

    <section class="privacy-zone" id="preferences" aria-labelledby="pref-title">
      <h2 id="pref-title">Preferências e autorizações opcionais</h2>
      <p>Você pode mudar a qualquer momento, sem custo. Cada mudança é registrada no histórico abaixo. Nenhuma opção opcional vem marcada à força para você.</p>
      ${data.preferences.map(item => `<form method="post" action="/settings/privacy/preference" class="pref">
        <input type="hidden" name="purpose" value="${item.purpose}"><input type="hidden" name="choice" value="${item.granted ? 'off' : 'on'}">
        <p><strong>${esc(item.label)}</strong>: ${item.granted ? 'ativado' : 'desativado'}${item.since ? ` desde ${time(item.since)}` : ' (sem mudança registrada)'}<br><small>${esc(item.detail)} Versão do texto: ${esc(consentPurposes[item.purpose].version)}.</small></p>
        <button class="secondary">${item.granted ? 'Desativar' : 'Ativar'}</button></form>`).join('')}
      <p>Notificações de limites de IA usam a permissão do próprio navegador, que você controla nele; o TalkByte não guarda essa escolha.</p>
    </section>

    <section class="privacy-zone" id="history" aria-labelledby="hist-title">
      <h2 id="hist-title">Histórico de preferências</h2>
      ${data.history.length ? `<table class="privacy-table"><caption>Registro imutável, do mais recente ao mais antigo</caption><thead><tr><th scope="col">Quando</th><th scope="col">Preferência (versão)</th><th scope="col">Resultado</th><th scope="col">Origem</th></tr></thead>
        <tbody>${data.history.map(row => `<tr><td>${time(row.at)}</td><td>${esc(row.purpose === 'age_declaration' ? `Declaração de idade mínima (${row.version.replace('min-', '')} anos)` : consentPurposes[row.purpose]?.label ?? row.purpose)} <span class="nb">(${esc(row.version)})</span></td><td>${row.granted ? 'Concedido' : 'Revogado'}</td><td>${esc({ signup: 'Cadastro', settings: 'Central de privacidade', profile: 'Perfil', system: 'Sistema', login: 'Acesso' }[row.source])}</td></tr>`).join('')}</tbody></table>`
    : '<p>Ainda não há mudanças registradas. Contas anteriores a este registro mostram só o estado atual acima.</p>'}
    </section>

    <section class="privacy-zone" id="sessions" aria-labelledby="sess-title">
      <h2 id="sess-title">Sessões ativas (dispositivos conectados)</h2>
      <table class="privacy-table"><caption>Sessões abertas nesta conta</caption><thead><tr><th scope="col">Aparelho</th><th scope="col">Aberta em</th><th scope="col">Última atividade</th><th scope="col">Ação</th></tr></thead>
        <tbody>${data.sessions.map(row => `<tr><td>${esc(row.label ?? 'Aparelho não identificado')}${row.current ? ' <strong>(esta sessão)</strong>' : ''}</td><td>${maybeTime(row.created)}</td><td>${maybeTime(row.seen)}</td>
          <td>${row.current ? '<span>Use Sair para encerrar</span>' : `<form method="post" action="/settings/privacy/sessions/revoke"><input type="hidden" name="id" value="${esc(row.id)}"><button class="secondary">Encerrar</button></form>`}</td></tr>`).join('')}</tbody></table>
      <form method="post" action="/settings/sessions/revoke-others"><button class="secondary"${data.sessions.length < 2 ? ' disabled' : ''}>Sair de todas as outras sessões</button></form>
      <p class="hint">Guardamos só navegador e sistema (resumo), nunca o texto completo do aparelho. O endereço de rede não é mostrado aqui.</p>
      <p><a href="/settings/alerts">Alertas de segurança</a>: avisos de acesso de aparelho novo e de alterações críticas na conta (senha, verificação em duas etapas, passkeys, exportação, exclusão).</p>
    </section>

    <section class="privacy-zone" id="cookies" aria-labelledby="cookies-title">
      <h2 id="cookies-title">Cookies e rastreadores</h2>
      <p>O TalkByte usa <strong>apenas cookies estritamente necessários</strong>, todos de primeira parte e HttpOnly. Não há cookie de estatística, publicidade ou rastreamento, nem script, pixel ou fonte de terceiros nas páginas. Por isso <strong>não existe banner de consentimento</strong>: o consentimento é exigido só para cookies opcionais, e não há nenhum. Se um dia houver, ele só será definido depois da sua escolha aqui.</p>
      <table class="privacy-table"><caption>Cookies que o TalkByte define</caption><thead><tr><th scope="col">Cookie</th><th scope="col">Finalidade</th><th scope="col">Duração</th><th scope="col">Quando</th></tr></thead>
        <tbody>${cookieInventory.map(item => `<tr><th scope="row"><code>${esc(item.name)}</code></th><td>${esc(item.purpose)}</td><td>${esc(item.duration)}</td><td>${esc(item.when)} (${esc(item.flags)})</td></tr>`).join('')}</tbody></table>
      <p>Em https, os nomes ganham o prefixo <code>__Host-</code>, que obriga Secure e impede que outro subdomínio os defina.</p>
      <h3>Armazenamento do navegador (não é cookie)</h3>
      <table class="privacy-table"><caption>O que fica só neste navegador</caption><thead><tr><th scope="col">Onde</th><th scope="col">Finalidade</th><th scope="col">Duração</th></tr></thead>
        <tbody>${browserStorage.map(item => `<tr><th scope="row">${esc(item.name)}</th><td>${esc(item.purpose)}</td><td>${esc(item.duration)}</td></tr>`).join('')}</tbody></table>
    </section>

    <section class="privacy-zone" id="requests" aria-labelledby="req-title">
      <h2 id="req-title">Solicitações LGPD</h2>
      <p>Canal gratuito para exercer seus direitos (art. 18). Cada pedido recebe um protocolo; a resposta é registrada em até ${requestDays} dias. Não envie documentos: sua conta já identifica você.</p>
      ${representativeBlock()}
      ${data.opened ? `<p role="status" class="notice">Solicitação registrada. Protocolo: <code>${esc(data.opened)}</code></p>` : ''}
      <form method="post" action="/settings/privacy/requests">
        <label>O que você quer pedir<select name="kind" required>${kindOptions}</select></label>
        <label>Sobre quais dados<select name="scope"><option value="account">Minha conta pessoal no TalkByte</option><option value="workspace">Dados tratados em um workspace de organização</option></select></label>
        <label>Workspace (só se escolheu workspace)<select name="workspace"><option value="">Nenhum</option>${data.workspaces.map(item => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('')}</select></label>
        <label>Detalhes (opcional, até 1500 caracteres)<textarea name="detail" rows="4" maxlength="1500"></textarea></label>
        <p class="hint">Em dados de workspace, a organização é a controladora: o pedido fica registrado e é encaminhado ao dono do workspace.</p>
        <button>Abrir solicitação</button>
      </form>
      ${data.requests.length ? `<table class="privacy-table"><caption>Minhas solicitações</caption><thead><tr><th scope="col">Protocolo</th><th scope="col">Tipo</th><th scope="col">Situação</th><th scope="col">Prazo</th></tr></thead>
        <tbody>${data.requests.map(row => `<tr><th scope="row" class="nw"><a href="/settings/privacy/requests/${esc(row.protocol)}">${esc(row.protocol)}</a></th><td>${esc(requestKinds[row.kind])}</td><td class="nw">${esc(statusLabel(row.status))}</td><td class="nw">${deadline(row)}</td></tr>`).join('')}</tbody></table>` : '<p>Você ainda não abriu solicitações.</p>'}
      ${data.ownerRequests.length ? `<h3>Pedidos de pessoas do seu workspace</h3><p>Você é o controlador desses dados. Responda dentro do prazo.</p>
        <table class="privacy-table"><caption>Solicitações dos seus workspaces</caption><thead><tr><th scope="col">Protocolo</th><th scope="col">Workspace</th><th scope="col">Tipo</th><th scope="col">Situação</th><th scope="col">Prazo</th></tr></thead>
        <tbody>${data.ownerRequests.map(row => `<tr><th scope="row" class="nw"><a href="/settings/privacy/queue/${esc(row.protocol)}">${esc(row.protocol)}</a></th><td>${esc(row.workspace ?? '')}</td><td>${esc(requestKinds[row.kind])}</td><td class="nw">${esc(statusLabel(row.status))}</td><td class="nw">${deadline(row)}</td></tr>`).join('')}</tbody></table>` : ''}
      <p>Sem conta ou sem acesso? Use o <a href="/privacidade">canal público de privacidade</a>.</p>
    </section>

    ${powersSection()}

    <section class="privacy-zone" id="documents" aria-labelledby="doc-title">${legalSection(data.legal, true, 'h2', 'doc-title')}</section>

    <section class="privacy-zone" id="more" aria-labelledby="more-title">
      <h2 id="more-title">Exportar e excluir</h2>
      <p><a href="/settings#export-title">Baixar meus dados</a>: arquivo JSON, com senha e, se ativa, verificação em duas etapas.</p>
      <p><a href="/settings#delete">Excluir minha conta</a>: agendada com carência de 7 dias e cancelável. Mensagens que você enviou a outras pessoas permanecem como Conta removida.</p>
    </section>
  </main>`);
}

export function legalSection(legal: { current: LegalRow[]; history: LegalRow[] }, signedIn: boolean, level: 'h2' | 'h1', id: string) {
  if (!legal.current.length && !legal.history.length) return `<${level} id="${id}">Documentos em validação jurídica</${level}>
    <p>As minutas da Política de Privacidade, dos Termos de Uso e dos demais documentos ainda estão em revisão jurídica e <strong>não estão em vigor</strong>. Quando houver uma versão aprovada, ela aparece aqui com data de vigência e histórico.</p>`;
  const row = (item: LegalRow) => `<li><a href="/privacidade/documentos/${esc(item.id)}">${esc(item.title)}</a> · versão ${esc(item.version)} · em vigor desde ${time(item.effective)}${
    signedIn ? (item.accepted ? ` · aceita em ${time(item.accepted)}` : item.state === 'approved' ? `<form method="post" action="/settings/privacy/documents/accept" class="inline"><input type="hidden" name="id" value="${esc(item.id)}"><button class="secondary">Registrar ciência</button></form>` : '') : ''}</li>`;
  return `<${level} id="${id}">Documentos legais</${level}><ul>${legal.current.map(row).join('')}</ul>
    ${legal.history.length ? `<h3>Versões anteriores</h3><ul>${legal.history.map(item => `<li>${esc(legalKinds[item.kind])}, versão ${esc(item.version)}: <a href="/privacidade/documentos/${esc(item.id)}">${esc(item.title)}</a></li>`).join('')}</ul>` : ''}`;
}

export function legalDocumentPage(doc: { title: string; version: string; body: string }) {
  return page(doc.title, `<main id="main-content" class="access-panel settings privacy" tabindex="-1"><header>${brand}<nav aria-label="Navegação"><a href="/privacidade">Privacidade</a></nav></header>
    <h1>${esc(doc.title)}</h1><p>Versão ${esc(doc.version)}</p><div class="wrap legal-body">${esc(doc.body)}</div></main>`);
}

export function requestPage(view: { request: RequestView; events: EventView[] }, canWithdraw: boolean) {
  return page('Solicitação ' + view.request.protocol, `<main id="main-content" class="access-panel settings privacy" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="/settings/privacy#requests">Central de privacidade</a></nav></header>
    <h1>Solicitação <span class="nw">${esc(view.request.protocol)}</span></h1>${fieldsView(view.request)}
    <h2>Histórico</h2>${timeline(view.events)}
    ${canWithdraw ? `<form method="post" action="/settings/privacy/requests/${esc(view.request.protocol)}/withdraw"><button class="secondary">Cancelar esta solicitação</button></form>` : ''}</main>`);
}

export function publicPrivacyPage(legal: { current: LegalRow[]; history: LegalRow[] }, signedIn: boolean, flash: { error?: string; created?: { protocol: string; code: string } } = {}) {
  return page('Privacidade', `<main id="main-content" class="access-panel settings privacy" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação">${signedIn ? '<a href="/settings/privacy">Central de privacidade</a>' : '<a href="/login">Entrar</a>'}</nav></header>
    <h1>Canal de privacidade</h1>
    <section class="privacy-zone" aria-labelledby="legal-title">${legalSection(legal, signedIn, 'h2', 'legal-title')}</section>
    <section class="privacy-zone" aria-labelledby="public-title"><h2 id="public-title">Solicitação sem login</h2>
      <p>Gratuito. Use se não consegue entrar na conta. <strong>Não envie documentos, senhas nem dados sensíveis.</strong> Por segurança, pedidos de acesso ou exportação de dados são atendidos com a conta; este canal registra e orienta. Para dados de um workspace corporativo, fale com a organização.</p>
      ${representativeBlock()}
      ${flash.created ? `<div class="recovery" role="status"><p>Solicitação registrada. Protocolo: <code>${esc(flash.created.protocol)}</code></p>
        <p>Código de acompanhamento (<strong>aparece só esta vez</strong>, guarde-o): <code>${esc(flash.created.code)}</code></p></div>` : ''}
      ${flash.error ? `<p role="alert" class="error">${esc(flash.error)}</p>` : ''}
      <form method="post" action="/privacidade/solicitar">
        <label>O que você quer pedir<select name="kind" required>${kindOptions}</select></label>
        <label>E-mail para contato (opcional)<input name="contact" type="email" autocomplete="email" maxlength="254"></label>
        <label>Descreva o pedido (até 1500 caracteres)<textarea name="detail" rows="4" maxlength="1500" required></textarea></label>
        <button>Enviar solicitação</button>
      </form>
      <h3>Acompanhar</h3>
      <form method="get" action="/privacidade/acompanhar">
        <label>Protocolo<input name="protocol" required maxlength="20" autocomplete="off" spellcheck="false" placeholder="LGPD-2026-XXXXXXXX"></label>
        <label>Código de acompanhamento<input name="code" required maxlength="40" autocomplete="off" spellcheck="false"></label>
        <button class="secondary">Ver andamento</button>
      </form>
    </section></main>`);
}

export function trackPage(view: { request: RequestView; events: EventView[] } | undefined) {
  return page('Acompanhar solicitação', `<main id="main-content" class="access-panel settings privacy" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="/privacidade">Canal de privacidade</a></nav></header><h1>Acompanhar solicitação</h1>
    ${view ? `${fieldsView({ ...view.request, detail: null })}<h2>Histórico</h2>${timeline(view.events)}` : '<p role="alert" class="error">Protocolo ou código não conferem.</p>'}</main>`);
}

export function queuePage(data: { rows: QueueRow[]; overdue: number; soon: number }, all: boolean) {
  return page('Fila LGPD', `<main id="main-content" class="access-panel settings privacy" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="/settings/privacy">Central de privacidade</a></nav></header><h1>Fila de solicitações LGPD</h1>
    <p><strong${data.overdue > 0 ? ' class="late"' : ''}>${data.overdue} vencida(s)</strong>, ${data.soon} vencendo em até 3 dias. Prazo padrão: ${requestDays} dias (art. 19, II). <a href="/settings/privacy/queue${all ? '' : '?all=1'}">${all ? 'Só abertas' : 'Incluir encerradas'}</a></p>
    <table class="privacy-table"><caption>Solicitações, mais urgentes primeiro</caption><thead><tr><th scope="col">Protocolo</th><th scope="col">Tipo</th><th scope="col">Canal</th><th scope="col">Situação</th><th scope="col">Prazo</th></tr></thead>
      <tbody>${data.rows.map(row => `<tr><th scope="row" class="nw"><a href="/settings/privacy/queue/${esc(row.protocol)}">${esc(row.protocol)}</a></th><td>${esc(requestKinds[row.kind])}${row.scope === 'workspace' ? ' (workspace)' : ''}</td>
        <td class="nw">${row.channel === 'public' ? 'Público' : 'Conta'}</td><td class="nw">${esc(statusLabel(row.status))}${row.escalated ? ' · escalada' : ''}</td><td class="nw">${deadline(row)}</td></tr>`).join('') || '<tr><td colspan="5">Nenhuma solicitação.</td></tr>'}</tbody></table></main>`);
}

const blockKindsView = new Set(['elimination', 'objection', 'consent_revocation']);
function blockSection(row: QueueRow) {
  const form = (action: 'block' | 'release', label: string) => `<form method="post" action="/settings/privacy/queue/${esc(row.protocol)}/${action}"><button class="secondary">${label}</button></form>`;
  if (row.blocked) return `<section class="privacy-zone" aria-labelledby="block-title"><h2 id="block-title">Bloqueio de dados ativo</h2>
    <p>Desde ${time(row.blocked)}. A conta não aparece na busca de perfis, no perfil público nem no Feed, e não publica. Nada foi apagado.</p>${form('release', 'Liberar o tratamento')}</section>`;
  if (row.closed || !blockKindsView.has(row.kind)) return '';
  return `<section class="privacy-zone" aria-labelledby="block-title"><h2 id="block-title">Bloquear o tratamento (art. 18, IV)</h2>
    <p>Suspende o uso não essencial dos dados desta conta: sai da busca de perfis, do perfil público e do Feed, e não publica. Não apaga nada e pode ser desfeito. Fica registrado na linha do tempo.</p>${form('block', 'Bloquear o tratamento')}</section>`;
}

export function queueItemPage(view: { request: QueueRow; events: EventView[] }, role: 'officer' | 'controller', error = '') {
  const row = view.request;
  const open = !row.closed;
  return page('Solicitação ' + row.protocol, `<main id="main-content" class="access-panel settings privacy" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="${role === 'officer' ? '/settings/privacy/queue' : '/settings/privacy#requests'}">Voltar</a></nav></header>
    <h1>Solicitação <span class="nw">${esc(row.protocol)}</span></h1>${error ? `<p role="alert" class="error">${esc(error)}</p>` : ''}
    ${fieldsView(row)}
    <dl class="facts"><dt>Canal</dt><dd>${row.channel === 'public' ? 'Público (sem login)' : 'Conta autenticada'}</dd>
      ${row.requester ? `<dt>Titular</dt><dd>${esc(row.requester)} (@${esc(row.username ?? '')})</dd>` : ''}
      ${row.contact && role === 'officer' ? `<dt>Contato informado</dt><dd>${esc(row.contact)}</dd>` : ''}
      ${row.assigned ? `<dt>Responsável</dt><dd>${esc(row.assigned)}</dd>` : ''}${row.escalated ? `<dt>Escalada em</dt><dd>${time(row.escalated)}</dd>` : ''}</dl>
    ${role === 'officer' && row.channel === 'account' ? blockSection(row) : ''}
    ${row.scope === 'workspace' && role === 'officer' ? '<p class="hint">Dados de workspace: a organização é a controladora. Registre o encaminhamento ao dono do workspace.</p>' : ''}
    <h2>Histórico (sem conteúdo sensível)</h2>${timeline(view.events)}
    ${open ? `<h2>Responder</h2>
    <form method="post" action="/settings/privacy/queue/${esc(row.protocol)}/decide">
      <label>Resposta fundamentada (10 a 4000 caracteres; não inclua dados pessoais nem documentos)<textarea name="response" rows="6" maxlength="4000"></textarea></label>
      <label>Decisão<select name="decision" required><option value="in_review">Marcar como em análise (sem resposta)</option><option value="answered">Responder e encerrar</option><option value="rejected">Recusar com justificativa</option>${role === 'officer' ? '<option value="forwarded">Encaminhar ao controlador</option>' : ''}</select></label>
      <button>Registrar</button></form>
    ${role === 'officer' ? `<form method="post" action="/settings/privacy/queue/${esc(row.protocol)}/escalate"><button class="secondary">Escalar à direção ou ao jurídico</button></form>` : ''}` : ''}</main>`);
}

// Acesso privilegiado sem 2FA ativa (privileged.ts): explica o motivo e leva direto à ativação.
export function factorRequiredPage(role: 'officer' | 'moderator', gap: 'account' | 'session' = 'account') {
  const what = role === 'officer' ? 'à fila e às decisões de privacidade (LGPD)' : 'à moderação do Feed, de perfis e de skills';
  if (gap === 'session') {
    return page('Entre de novo com a verificação em duas etapas', `<main id="main-content" class="access-panel settings privacy" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="/settings">Configurações</a></nav></header>
    <h1>Entre de novo com um segundo fator</h1>
    <p role="alert" class="error">Sua conta tem acesso ${esc(what)}, mas esta sessão foi aberta só com a senha (ou em um dispositivo lembrado). Esse acesso exige uma sessão aberta com o código do aplicativo ou com uma passkey.</p>
    <p>Saia e entre de novo: informe o código da verificação em duas etapas ou use a passkey. Em um dispositivo lembrado, remova-o em Configurações antes de sair.</p>
    <form method="post" action="/logout"><button>Sair e entrar de novo</button></form></main>`);
  }
  return page('Verificação em duas etapas necessária', `<main id="main-content" class="access-panel settings privacy" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="/settings">Configurações</a></nav></header>
    <h1>Ative a verificação em duas etapas</h1>
    <p role="alert" class="error">Sua conta tem acesso ${esc(what)}, que exige um segundo fator forte. Para continuar, ative a verificação em duas etapas ou cadastre uma passkey; sem isso, esse acesso fica bloqueado.</p>
    <p>Leva cerca de um minuto, com um aplicativo autenticador ou com o PIN ou a biometria do aparelho. Depois de ativar, saia e entre de novo com o segundo fator, e volte a esta página.</p>
    <p><a class="button" href="/settings#security">Ativar a verificação em duas etapas</a></p>
    <p><a class="button secondary" href="/settings#passkeys">Cadastrar uma passkey</a></p></main>`);
}
