import { dateText } from './account-views.ts';
import type { AiPolicy, IntegrationDevice } from './integrations.ts';
import { aiProviderList as aiProviders } from './codex-migration.ts';
import { brand, escapeHtml as esc, page } from './views.ts';

// Página /settings/integrations (LGPD-111, 032, 085) e a seção de IA do painel do workspace (LGPD-127). Todo texto dinâmico passa por escape;
// sem script nem estilo inline (CSP). Reaproveita as classes da central de privacidade (privacy-zone, choice, facts).
const time = (date: Date) => `<time datetime="${date.toISOString()}">${esc(dateText(date))}</time>`;
const remoteText = { pending: 'diagnóstico aguardando aprovação no computador', running: 'diagnóstico em andamento' } as const;
const jobText = { pending: 'tarefa aguardando aprovação no computador', running: 'tarefa em execução', cancelling: 'cancelamento solicitado' } as const;

export type IntegrationFlash = { notice?: string; error?: string };
export type IntegrationView = { devices: IntegrationDevice[]; announced: Map<string, { adapter: string; model: string }[]>; owned: { id: string; name: string }[]; flash?: IntegrationFlash };

function deviceSection(device: IntegrationDevice, announced: { adapter: string; model: string }[] = []) {
  const { permission } = device;
  const state = device.revoked ? 'Revogado' : permission.paused ? 'Pausado' : 'Ativo';
  const live = [device.remote ? remoteText[device.remote] : '', ...device.jobs.map(job => `${job.adapter}: ${jobText[job.state]}`), device.grantOpen ? 'concessão de despacho de uso único emitida' : ''].filter(Boolean);
  const id = `device-${device.id}`;
  return `<section class="privacy-zone" id="${id}" aria-labelledby="${id}-title">
      <h2 id="${id}-title">${esc(device.name)}</h2>
      <dl class="facts"><dt>Workspace</dt><dd>${esc(device.workspaceName)}</dd><dt>Situação</dt><dd><strong>${state}</strong>${permission.paused ? ` desde ${time(permission.paused)}` : ''}</dd>
        <dt>Último contato</dt><dd>${time(device.lastSeen)} <small>(não garante conexão ativa)</small></dd>
        <dt>Adaptadores de IA</dt><dd>${announced.length ? announced.map(item => `${esc(item.adapter)} · modelo anunciado agora: <code>${esc(item.model)}</code>`).join('<br>') : 'nenhum modelo anunciado agora'}</dd>
        <dt>Em andamento</dt><dd>${live.length ? esc(live.join('; ')) : 'nada'}</dd></dl>
      ${device.revoked ? '<p>Este dispositivo foi revogado e não recebe mais nenhuma operação.</p>' : `
      <form method="post" action="/settings/integrations/permissions">
        <input type="hidden" name="id" value="${esc(device.id)}">
        <fieldset><legend>Operações permitidas neste dispositivo</legend>
          <label class="choice"><input type="checkbox" name="diagnostic" value="1"${permission.allowDiagnostic ? ' checked' : ''}> Diagnóstico (conferir se o Bridge responde)</label>
          <label class="choice"><input type="checkbox" name="generate" value="1"${permission.allowGenerate ? ' checked' : ''}> Geração de texto pelo modelo local</label></fieldset>
        <label>Modelos permitidos<input name="models" maxlength="2200" value="${esc((permission.models ?? []).join(', '))}" aria-describedby="${id}-models" spellcheck="false" autocomplete="off"></label>
        <small id="${id}-models">Nomes separados por vírgula (até 20). Em branco: qualquer modelo local.</small>
        <button>Salvar permissões</button></form>
      <form method="post" action="/settings/integrations/pause">
        <input type="hidden" name="id" value="${esc(device.id)}"><input type="hidden" name="mode" value="${permission.paused ? 'resume' : 'pause'}">
        <button class="secondary">${permission.paused ? 'Reativar este dispositivo' : 'Desativar este dispositivo (pausa)'}</button>
        <small>${permission.paused ? 'Volta a aceitar as operações permitidas acima.' : 'Bloqueia novas operações. Não interrompe o que já está em execução; use Revogar para isso.'}</small></form>
      <form method="post" action="/settings/integrations/revoke" data-confirm="Revogar este dispositivo? A credencial dele deixa de valer e as tarefas em andamento são interrompidas. Para voltar, será preciso parear de novo.">
        <input type="hidden" name="id" value="${esc(device.id)}"><button class="secondary danger">Revogar dispositivo</button></form>`}
    </section>`;
}

export function integrationsPage(view: IntegrationView) {
  const { devices, flash } = view;
  return page('Integrações e permissões', `<main id="main-content" class="access-panel settings privacy" tabindex="-1">
    <header>${brand}<nav aria-label="Navegação"><a href="/settings">Configurações</a> <a href="/settings/privacy">Central de privacidade</a></nav></header>
    <h1>Integrações e permissões</h1>
    <p>Aqui você vê tudo o que a sua conta liga ao TalkByte por computador: dispositivos do Bridge, o adaptador de IA local de cada um e o que está em andamento (diagnósticos e concessões de despacho de uso único). Para cada dispositivo você escolhe as <strong>operações</strong> (diagnóstico, geração de texto) e os <strong>modelos</strong> permitidos. O servidor confere essas regras em cada passo (abrir a tarefa, emitir a concessão, entregar ao modelo e aprovar o diagnóstico) e recusa o que não estiver permitido.</p>
    <p>A granularidade é dispositivo, operação e modelo. O Bridge não tem a noção de subagente, então não há permissão por subagente. Cada mudança fica na trilha de auditoria (sem texto de conversa). Desativar ou revogar um dispositivo não afeta os seus direitos de titular: exportar, corrigir e excluir os seus dados continuam em <a href="/settings/privacy">Privacidade e segurança</a>.</p>
    ${flash?.notice ? `<p role="status" class="notice">${esc(flash.notice)}</p>` : ''}
    ${flash?.error ? `<p role="alert" class="error">${esc(flash.error)}</p>` : ''}
    ${devices.length ? devices.map(device => deviceSection(device, view.announced.get(device.id))).join('') : `<section class="privacy-zone"><h2>Nenhum dispositivo</h2>
      <p>Você ainda não vinculou nenhum computador. Gere o código de pareamento em Dispositivos de um workspace seu e use o Bridge para vincular.</p>
      ${view.owned.length ? `<ul>${view.owned.map(item => `<li><a href="/devices?workspace=${esc(item.id)}">Dispositivos de ${esc(item.name)}</a></li>`).join('')}</ul>` : ''}</section>`}
    ${view.owned.length ? `<section class="privacy-zone" id="workspaces" aria-labelledby="workspaces-title"><h2 id="workspaces-title">IA permitida por workspace</h2>
      <p>O dono de cada workspace define quais provedores e modelos de IA valem ali, no painel de privacidade do workspace. A regra vale junto com as permissões do dispositivo: vence a mais restrita.</p>
      <ul>${view.owned.map(item => `<li><a href="/workspace-privacy?workspace=${esc(item.id)}#ai">${esc(item.name)}</a></li>`).join('')}</ul></section>` : ''}
  </main>`);
}

const providerNames: Record<typeof aiProviders[number], string> = {
  ollama: 'Ollama (modelos locais, pelo Bridge)',
  'claude-code': 'Claude Code (CLI logada na conta de quem usa, pelo Bridge, sem ferramentas)',
  codex: 'Codex (CLI logada na conta de quem usa, pelo Bridge, sandbox somente leitura, sem ferramentas)'
};

/** Seção "IA permitida" do painel do workspace. `reauth` e `area` vêm de workspace-policy-views para manter a mesma confirmação de senha e 2FA. */
export function aiPolicySection(policy: AiPolicy, query: string, reauth: string, error: string) {
  const providerChecked = (name: string) => !policy.providers || policy.providers.includes(name);
  return `<section class="privacy-zone" id="ai" aria-labelledby="ai-title"><h2 id="ai-title">IA permitida neste workspace</h2>
      <p>Hoje: <strong>${policy.enabled ? 'IA permitida' : 'IA desligada'}</strong>${policy.enabled ? `; provedores: ${policy.providers ? esc(policy.providers.join(', ')) : 'todos'}; modelos: ${policy.models ? esc(policy.models.join(', ')) : 'qualquer modelo local'}` : ''}.
        ${policy.updatedAt ? `Alterada em ${time(policy.updatedAt)}.` : 'Sem restrição definida (padrão).'}</p>
      <p>Vale para as conversas de IA feitas neste workspace (página Agente), em cada tarefa nova e antes de a concessão de despacho ser emitida. Vale junto com as permissões que cada pessoa dá aos seus dispositivos em <a href="/settings/integrations">Integrações</a>: vence a regra mais restrita. Não apaga conversas anteriores. O que roda fora de um workspace, no computador de cada pessoa, não passa por esta regra.</p>
      ${error ? `<p id="ai-error" class="error" role="alert">${esc(error)}</p>` : ''}
      <form method="post" action="/workspace-privacy/ai${query}">
        <fieldset><legend>Uso de IA</legend>
          <label class="choice"><input type="radio" name="enabled" value="1"${policy.enabled ? ' checked' : ''}> Permitida (com as restrições abaixo)</label>
          <label class="choice"><input type="radio" name="enabled" value="0"${policy.enabled ? '' : ' checked'}> Desligada neste workspace</label></fieldset>
        <fieldset><legend>Provedores permitidos</legend>
          ${aiProviders.map(name => `<label class="choice"><input type="checkbox" name="provider" value="${name}"${providerChecked(name) ? ' checked' : ''}> ${esc(providerNames[name])}</label>`).join('')}</fieldset>
        <label>Modelos permitidos<input name="models" maxlength="2200" value="${esc((policy.models ?? []).join(', '))}" aria-describedby="ai-models" spellcheck="false" autocomplete="off"${error ? ' aria-describedby="ai-error ai-models"' : ''}></label>
        <small id="ai-models">Nomes separados por vírgula (até 20). Em branco: qualquer modelo local.</small>
        ${reauth}
        <button>Salvar política de IA</button></form></section>`;
}
