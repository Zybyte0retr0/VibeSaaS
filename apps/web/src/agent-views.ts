// A3 · Chat individual por IA: lista na lateral, conversa e controles. Todo texto de pessoas, computadores e modelos passa por escapeHtml.
import type { Access, Viewer } from './auth.ts';
import type { Notice } from './agent-notices.ts';
import { noticeList } from './notification-views.ts';
import { retentionChoices, type AgentChat, type ChatMessage } from './agent-chats.ts';
import { brand, closeMenu, dateFormatter, escapeHtml, icon, jump, menu, page, roleLabels, sidebarFooter, topNav, workspaceTools } from './views.ts';

export type ChatState = 'online' | 'busy' | 'offline' | 'limited' | 'revoked';
export type ChatEntry = AgentChat & { state: ChatState };

export const chatStateLabels: Record<ChatState, string> = {
  online: 'Online', busy: 'Ocupado', offline: 'Offline', limited: 'Limite atingido', revoked: 'Revogado'
};
const jobStateLabels: Record<string, string> = {
  pending: 'Aguardando aprovação', running: 'Em andamento', cancelling: 'Parada pedida',
  completed: 'Concluída', cancelled: 'Cancelada no Bridge', denied: 'Recusada',
  failed: 'Falhou', revoked: 'Revogada', expired: 'Expirada', interrupted: 'Resultado desconhecido'
};
const adapterNames: Record<string, string> = { ollama: 'Ollama', 'claude-code': 'Claude Code', codex: 'Codex' };
const adapterName = (adapter: string) => Object.hasOwn(adapterNames, adapter) ? adapterNames[adapter] : adapter;
// O que cada adaptador não faz, dito no próprio chat.
const adapterNotes: Record<string, string> = { 'claude-code': ' · sem ferramentas nem acesso a arquivos',
  codex: ' · sandbox somente leitura, sem comandos, ferramentas nem acesso a arquivos' };
// Símbolos próprios (sem marcas de terceiros); adaptadores novos recebem o genérico.
const glyphs: Record<string, string> = {
  ollama: 'M5 5h14v10H5zM9 19h6M12 15v4',
  'claude-code': 'M12 3v18M3 12h18M6 6l12 12M18 6L6 18',
  codex: 'M9 6l-6 6 6 6M15 6l6 6-6 6'
};
const adapterIcon = (adapter: string) => `<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="${Object.hasOwn(glyphs, adapter) ? glyphs[adapter] : 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 9v6M9 12h6'}"/></svg>`;

// Seção "IAs" da lateral. `base` já termina com o escopo do workspace (/agent?workspace=…).
export function aiNav(base: string, chats: ChatEntry[], current?: string, unread = 0, limits = false) {
  return `<nav class="ai-list" aria-label="IAs"><h2>IAs</h2>
    <a href="${base}&amp;room=limits"${limits ? ' aria-current="page"' : ''}>${icon('bolt')}<span class="ai-name">Avisos de limites</span> <b data-unread aria-label="não lidos"${unread ? '' : ' hidden'}>${unread}</b></a>
    ${chats.map(chat => `<a href="${base}&amp;chat=${chat.id}"${chat.id === current ? ' aria-current="page"' : ''}>${adapterIcon(chat.adapter)}
      <span class="ai-name">${escapeHtml(chat.model)}<small>${escapeHtml(adapterName(chat.adapter))} · ${escapeHtml(chat.device_name)}</small></span>
      <span class="ai-state" data-chat-state="${chat.id}" data-state="${chat.state}">${chatStateLabels[chat.state]}</span></a>`).join('')
      || '<p class="ai-empty">Nenhuma IA conectada ainda.</p>'}
  </nav>`;
}

export type AgentView = {
  viewer: Viewer; access: Access; revision: string; chats: ChatEntry[]; chat?: ChatEntry; alerts: Notice[]; limits: boolean;
  messages: ChatMessage[];
  unread: number; account: string;
  attempt?: { id: string; state: string; expiresAt: number; sent?: string };
  recent: { id: string; state: string; created_at: Date }[];
  masked: number; blocked: boolean; saved?: string; desktop?: boolean;
};

export function agentPage(view: AgentView) {
  const { access, chat, chats, alerts, limits, messages, attempt, recent } = view;
  const scope = `?workspace=${access.workspace_id}`;
  const base = `/agent${scope}`;
  const unread = view.unread;
  const title = limits ? 'Avisos de limites' : chat ? `${chat.model} · ${chat.device_name}` : 'Conecte uma IA';
  const running = attempt && ['pending', 'running', 'cancelling'].includes(attempt.state);
  const online = chat && chat.state !== 'offline' && chat.state !== 'revoked';
  // Resposta já guardada aparece pelo histórico; o painel ao vivo não a repete.
  const answered = attempt && !running && messages.some(item => item.attempt_id === attempt.id && item.role === 'assistant');
  const live = attempt && !answered ? attempt : undefined;
  const sentStored = live && messages.some(item => item.attempt_id === live.id && item.role === 'user');

  const message = (role: string, body: string, when?: Date) => `<li class="ai-message" data-role="${role}">
    <p class="ai-who">${role === 'user' ? 'Você' : 'IA'}${when ? ` <time datetime="${when.toISOString()}">${escapeHtml(dateFormatter.format(when))}</time>` : ''}</p>
    <pre class="agent-output">${escapeHtml(body)}</pre></li>`;

  const setup = view.desktop ? 'Abra <a href="/devices' + scope + '">Dispositivos</a> e escolha Ligar este computador (precisa do Ollama com um modelo).'
    : 'Instale o Bridge no computador, pareie em <a href="/devices' + scope + '">Dispositivos</a> e inicie um modelo autorizado.';
  const conversation = !chat ? '<p class="ai-empty">' + setup + ' O chat aparece aqui sozinho.</p>' : `
    <ol class="ai-thread" data-thread aria-label="Conversa">
      ${messages.map(item => message(item.role, item.body, item.created_at)).join('')}
      ${live ? `${live.sent && !sentStored ? message('user', live.sent) : ''}
      <li class="ai-message" data-role="assistant" data-attempt="${live.id}" data-expires="${live.expiresAt}"
        data-agent-events="/agent/events${scope}&amp;v=${view.revision}&amp;chat=${chat.id}&amp;session=${live.id}">
        <p class="ai-who">IA</p>
        <p class="ai-status" role="status" data-status>${escapeHtml(jobStateLabels[live.state] ?? '')}</p>
        <div class="ai-approval" data-approval${live.state === 'pending' ? '' : ' hidden'}>
          <h3>Aprove no computador ${escapeHtml(chat.device_name)}</h3>
          <p>${view.desktop ? 'Uma janela do TalkByte abre no computador com o texto. Confira e escolha <strong>Enviar ao modelo</strong> para enviar a' : 'No terminal do Bridge, confira o pedido e responda <strong>s</strong> para enviar ao modelo'} ${escapeHtml(chat.model)}. Sem resposta, nada é enviado.
          O pedido vence às <time datetime="${new Date(live.expiresAt).toISOString()}">${escapeHtml(dateFormatter.format(new Date(live.expiresAt)))}</time>.</p>
        </div>
        <pre class="agent-output" data-output></pre>
        <p class="ai-lost" data-lost hidden>Parte do texto temporário já foi descartada e não pode ser recuperada.</p>
        <form action="/agent/cancel${scope}" method="post" data-stop${running ? '' : ' hidden'}>
          <input type="hidden" name="id" value="${live.id}"><input type="hidden" name="chat" value="${chat.id}">
          <button class="secondary">Parar</button>
          <small>Parar pede ao Bridge que interrompa. Não garante que o modelo parou de calcular.</small>
        </form>
      </li>` : ''}
    </ol>
    ${!messages.length && !live ? '<p class="ai-empty" data-empty>Nenhuma mensagem nesta tela. Escreva abaixo para começar.</p>' : ''}`;

  const composer = !chat || chat.revoked ? (chat ? '<p class="ai-note">O computador deste chat foi revogado. O histórico guardado continua aqui até vencer ou você apagar.</p>' : '') : `
    <p class="ai-note" data-offline${online ? ' hidden' : ''}>IA offline. ${view.desktop ? 'Confira em Dispositivos se a IA deste computador está ligada com este modelo.' : 'Inicie o Bridge deste computador com este modelo para enviar mensagens.'}</p>
    <form class="ai-composer" action="/agent/start${scope}" method="post" data-computer="${escapeHtml(chat.device_name)}" data-model="${escapeHtml(chat.model)}" data-composer${online ? '' : ' hidden'}>
      <input type="hidden" name="selection" value="${chat.device_id}|${escapeHtml(chat.model)}">
      <input type="hidden" name="chat" value="${chat.id}">
      <label>Nova mensagem<textarea name="prompt" maxlength="4096" rows="3" required aria-describedby="prompt-guard"></textarea></label>
      <div class="ai-composer-row">
        <label class="discovery"><input type="checkbox" name="unmasked" value="1"> Enviar sem mascarar dados pessoais</label>
        <button>Solicitar aprovação</button>
      </div>
      <p class="ai-feedback" role="status" data-feedback></p>
      <details><summary>O que é conferido antes de enviar</summary>
        <p id="prompt-guard">Credenciais (senhas, tokens, chaves) bloqueiam o envio. CPF, CNPJ, cartão, e-mail e telefone são trocados por um marcador, a menos que você marque a opção acima. A máscara reduz o risco, mas o resto do texto ainda pode identificar alguém.</p>
      </details>
    </form>`;

  const history = !chat ? '' : `<details class="ai-history"${view.saved ? ' open' : ''}><summary>Histórico: ${chat.retention_days ? `guardado por ${chat.retention_days} dias` : 'desligado'}</summary>
    <p>${chat.retention_days
      ? 'As próximas mensagens e respostas completas deste chat ficam guardadas na sua conta. Só você lê. Entram na exportação dos seus dados e saem na exclusão da conta.'
      : 'O texto é temporário: some quando você sai do chat e nada dele é gravado.'}</p>
    ${view.saved ? '<p role="status">Preferência de histórico salva.</p>' : ''}
    ${chat.revoked ? '' : `<form action="/agent/history${scope}" method="post">
      <input type="hidden" name="chat" value="${chat.id}">
      <label>Guardar histórico deste chat
        <select name="days">${retentionChoices.map(days => `<option value="${days}"${days === (chat.retention_days ?? 30) ? ' selected' : ''}>por ${days} dias</option>`).join('')}</select></label>
      <button class="secondary">${chat.retention_days ? 'Mudar prazo' : 'Ligar histórico'}</button>
      ${chat.retention_days ? '<small>Um prazo menor vale também para o que já está guardado.</small>' : '<small>Vale só para as próximas mensagens.</small>'}
    </form>`}
    ${chat.retention_days ? `<form action="/agent/history${scope}" method="post" data-confirm="Desligar o histórico e apagar todas as mensagens guardadas deste chat? Não há como desfazer.">
      <input type="hidden" name="chat" value="${chat.id}"><input type="hidden" name="days" value="off">
      <button class="danger secondary">Desligar e apagar</button></form>` : ''}
  </details>
  ${recent.length ? `<details class="ai-history"><summary>Sessões recentes</summary><ul>${recent.map(job => `<li><a href="${base}&amp;chat=${chat.id}&amp;session=${job.id}">${escapeHtml(dateFormatter.format(job.created_at))}</a> · ${escapeHtml(jobStateLabels[job.state] ?? 'Indisponível')}</li>`).join('')}</ul></details>` : ''}`;

  return page('Chats de IA', `<div class="workspace ai-workspace">
    <aside id="sidebar" aria-label="Navegação">
      <div class="side-title">${brand}${closeMenu}</div>
      <div class="options" tabindex="0" role="region" aria-label="Opções dos chats de IA">
      ${jump}
      <div class="workspace-label">${escapeHtml(access.workspace_name)} · ${roleLabels[access.role]}</div>
      ${aiNav(base, chats, limits ? undefined : chat?.id, unread, limits)}
      <nav aria-label="Atalhos">
        <a href="/?workspace=${access.workspace_id}">${icon('chat')}Voltar ao workspace</a>
      </nav>
      ${workspaceTools(access)}
      </div>
      ${sidebarFooter(view.viewer)}
    </aside>
    <main id="main-content" tabindex="-1" class="conversation" data-ai data-states="/agent/chats${scope}&amp;v=${view.revision}"${chat && !limits ? ` data-chat="${chat.id}"` : ''}>
      <header>${menu}<h1>${escapeHtml(title)}</h1>
      ${chat && !limits ? `<span class="ai-state" data-chat-state="${chat.id}" data-state="${chat.state}">${chatStateLabels[chat.state]}</span>` : ''}${topNav(access)}</header>
      <div class="history" tabindex="0" role="region" aria-label="${limits ? 'Avisos' : 'Mensagens com a IA'}">
      ${limits ? `<p>O Bridge informa quando uma cota volta. Só os avisos das suas IAs, de qualquer workspace seu, guardados por alguns dias. <a href="/settings/notifications">Configurar notificações</a></p>
        <button type="button" class="secondary" data-notify>Ativar notificações neste aparelho</button>
        <p role="status" data-permission></p>
        <form action="/agent/read${scope}" method="post" data-read-all${unread ? '' : ' hidden'}><input type="hidden" name="id" value="all"><input type="hidden" name="upto" data-upto value="${alerts[0]?.seq ?? 0}"><button class="secondary">Marcar tudo como lido</button></form>
        ${noticeList(alerts, scope)}`
      : `${chat ? `<p class="ai-note">${escapeHtml(adapterName(chat.adapter))} em ${escapeHtml(chat.device_name)}${Object.hasOwn(adapterNotes, chat.adapter) ? adapterNotes[chat.adapter] : ''} · aprovação no computador a cada mensagem · só você vê este chat</p>` : ''}
        ${view.blocked ? '<p role="alert" class="error">O texto parecia conter credenciais (senha, token ou chave). Nada foi enviado nem guardado. Remova o trecho e tente de novo.</p>' : ''}
        ${view.masked ? `<p role="status">${view.masked} trecho${view.masked > 1 ? 's' : ''} com dado pessoal ${view.masked > 1 ? 'foram mascarados' : 'foi mascarado'} antes do envio.</p>` : ''}
        ${conversation}`}
      <p role="status" data-alerts="/agent/limits/events${scope}&amp;v=${view.revision}" data-list="/agent/limits${scope}&amp;v=${view.revision}" data-cursor="${alerts[0]?.seq ?? 0}"></p>
      <span hidden data-account="${view.account}"></span>
      </div>
      ${limits ? '' : `<div class="ai-footer">${composer}${history}</div>`}
    </main>
  </div>`, ['/agent.js', '/limits.js']);
}
