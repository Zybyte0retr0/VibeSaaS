// Chats de IA: streaming com retomada, envio sem recarregar, parada e estado das conexões. Texto remoto entra só por nós de texto.
// Nada é guardado no navegador: ao sair da página o texto temporário é descartado.
{
  const root = document.querySelector('[data-ai]');
  const thread = root?.querySelector('[data-thread]');
  const composer = root?.querySelector('[data-composer]');
  const history = root?.querySelector('.history');
  const labels = new Map([
    ['pending', 'Aguardando aprovação no computador'], ['running', 'Respondendo'],
    ['cancelling', 'Parada pedida. Aguardando o computador confirmar'], ['completed', 'Concluída'],
    ['cancelled', 'Cancelada no Bridge. Parada no provedor sem confirmação'], ['denied', 'Recusada'], ['failed', 'Falha na geração'],
    ['interrupted', 'Interrompida. Resultado desconhecido'], ['expired', 'Sessão expirada'], ['revoked', 'Dispositivo revogado']
  ]);
  const reasons = new Map([
    ['cancelled_before_start', 'Cancelada antes da aprovação'],
    ['bridge_reported_not_started', 'Cancelada antes do despacho'],
    ['bridge_stopped_before_provider', 'O Bridge cancelou antes de enviar ao provedor'],
    ['transport_aborted', 'Transporte interrompido. Parada do provedor sem confirmação'],
    ['transport_abort_unconfirmed', 'Sessão cancelada. Interrupção do transporte sem confirmação'],
    ['policy_denied', 'Recusada pelas permissões deste dispositivo ou do workspace'],
    ['dispatch_grant_expired', 'A autorização venceu antes do envio']
  ]);
  const stateLabels = { online: 'Online', busy: 'Ocupado', offline: 'Offline', limited: 'Limite atingido', revoked: 'Revogado' };
  const active = new Set(['pending', 'running', 'cancelling']);
  const sources = new Set();
  let retired = false;
  let sending = false;
  let following = 0;

  const element = (tag, className, text = '') => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = text;
    return node;
  };
  // Em janela baixa quem rola é a conversa inteira (style.css); nas demais, só o histórico. `past` é o que falta para ver o fim dele.
  const whole = () => getComputedStyle(history).overflowY === 'visible';
  const past = () => whole() ? history.getBoundingClientRect().bottom - root.getBoundingClientRect().bottom
    : history.scrollHeight - history.scrollTop - history.clientHeight;
  const nearBottom = () => history && past() < 120;
  const toBottom = () => { if (history) (whole() ? root : history).scrollTop += past(); };
  const busy = () => {
    const button = composer?.querySelector('button');
    if (button) button.disabled = sending || following > 0;
  };

  function follow(item) {
    const url = item.dataset.agentEvents;
    const status = item.querySelector('[data-status]');
    const output = item.querySelector('[data-output]');
    const approval = item.querySelector('[data-approval]');
    const lost = item.querySelector('[data-lost]');
    const stop = item.querySelector('[data-stop]');
    let cursor = 0;
    let retries = 0;
    let state = '';
    let finished = false;
    let source;
    following++;
    busy();
    const finish = () => {
      if (finished) return;
      finished = true;
      following--;
      source.close();
      sources.delete(source);
      if (stop) stop.hidden = true;
      approval.hidden = true;
      busy();
      void refreshStates(false);
    };
    const apply = event => {
      if (retired || finished) return;
      const next = Number(event.lastEventId);
      if (next <= cursor) return;
      // Lacuna: reabre e recebe de novo desde o início; o que já foi aplicado é ignorado.
      if (next !== cursor + 1) return reopen();
      cursor = next;
      retries = 0;
      const data = JSON.parse(event.data);
      const stick = nearBottom();
      state = data.state;
      if (data.kind === 'text') {
        if (data.text === undefined) {
          lost.hidden = false;
          output.replaceChildren();
        } else if (lost.hidden) output.append(document.createTextNode(data.text));
      }
      status.textContent = data.state === 'expired' && data.reason === 'transport_abort_unconfirmed'
        ? 'Sessão expirada. Interrupção do transporte sem confirmação'
        : reasons.get(data.reason) ?? labels.get(data.state) ?? '';
      approval.hidden = data.state !== 'pending';
      if (stop) stop.hidden = !['pending', 'running'].includes(data.state);
      if (data.state === 'revoked' || data.state === 'interrupted') output.replaceChildren();
      if (stick) toBottom();
    };
    function open() {
      source = new LiveSource(url);
      sources.add(source);
      source.addEventListener('output', apply);
      source.addEventListener('error', () => {
        if (finished || retired) return;
        status.textContent = 'Reconectando';
        if (source.readyState === EventSource.CLOSED) reopen();
      });
      source.addEventListener('closed', () => {
        if (active.has(state)) status.textContent = 'Acompanhamento encerrado. Recarregue a página.';
        finish();
      });
      source.addEventListener('revoked', () => {
        finish();
        document.querySelector('main')?.replaceChildren();
        location.replace('/workspaces');
      });
    }
    function reopen() {
      source.close();
      sources.delete(source);
      if (++retries > 5) {
        status.textContent = 'Acompanhamento indisponível. Recarregue a página. O pedido não é enviado de novo.';
        following--;
        finished = true;
        busy();
        return;
      }
      setTimeout(() => { if (!retired && !finished) open(); }, 1000 * retries);
    }
    open();
  }

  function attemptItem(data) {
    const item = element('li', 'ai-message');
    item.dataset.role = 'assistant';
    item.dataset.agentEvents = data.events;
    const chat = root.dataset.chat;
    const approval = element('div', 'ai-approval');
    approval.dataset.approval = '';
    const until = new Date(data.expiresAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    approval.append(element('h3', '', 'Aprove no computador ' + composer.dataset.computer),
      element('p', '', 'No terminal do Bridge, confira o pedido e responda s para enviar ao modelo ' + composer.dataset.model + '. Sem resposta, nada é enviado. O pedido vence às ' + until + '.'));
    const status = element('p', 'ai-status', labels.get('pending'));
    status.setAttribute('role', 'status');
    status.dataset.status = '';
    const output = element('pre', 'agent-output');
    output.dataset.output = '';
    const lost = element('p', 'ai-lost', 'Parte do texto temporário já foi descartada e não pode ser recuperada.');
    lost.dataset.lost = '';
    lost.hidden = true;
    const stop = element('form', '');
    stop.method = 'post';
    stop.action = composer.action.replace('/agent/start', '/agent/cancel');
    stop.dataset.stop = '';
    for (const [name, value] of [['id', data.session], ['chat', chat]]) {
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = name;
      input.value = value;
      stop.append(input);
    }
    stop.append(element('button', 'secondary', 'Parar'),
      element('small', '', 'Parar pede ao Bridge que interrompa. Não garante que o modelo parou de calcular.'));
    item.append(element('p', 'ai-who', 'IA'), status, approval, output, lost, stop);
    return item;
  }

  async function send() {
    if (sending || following) return;
    const feedback = composer.querySelector('[data-feedback]');
    const text = composer.elements.prompt;
    sending = true;
    busy();
    feedback.textContent = 'Enviando…';
    try {
      const response = await fetch(composer.action, {
        method: 'POST', body: new URLSearchParams(new FormData(composer)), headers: { Accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(15000)
      });
      if (response.status === 422) {
        feedback.textContent = 'O texto parecia conter credenciais (senha, token ou chave). Nada foi enviado nem guardado. Remova o trecho e tente de novo.';
        return;
      }
      if (!response.ok) {
        feedback.textContent = response.status === 409 ? 'Não foi possível enviar: a IA está ocupada ou offline, ou o limite de execuções foi atingido.'
          : response.status === 403 ? 'As permissões deste dispositivo ou do workspace não permitem este envio.'
            : response.status === 429 ? 'Muitos envios. Aguarde antes de tentar de novo.'
              : 'Não foi possível enviar. Recarregue a página e confira.';
        return;
      }
      const data = await response.json();
      if (retired) return;
      root.querySelector('[data-empty]')?.remove();
      const mine = element('li', 'ai-message');
      mine.dataset.role = 'user';
      mine.append(element('p', 'ai-who', 'Você'), element('pre', 'agent-output', data.sent));
      const item = attemptItem(data);
      thread.append(mine, item);
      text.value = '';
      feedback.textContent = !data.masked ? '' : data.masked + (data.masked > 1 ? ' trechos com dado pessoal foram mascarados' : ' trecho com dado pessoal foi mascarado') + ' antes do envio.';
      follow(item);
      toBottom();
    } catch {
      feedback.textContent = 'Resultado do envio incerto. Recarregue a página antes de enviar de novo.';
    } finally {
      sending = false;
      busy();
    }
  }

  composer?.addEventListener('submit', event => {
    event.preventDefault();
    void send();
  });
  composer?.elements.prompt.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) composer.requestSubmit();
  });
  thread?.addEventListener('submit', async event => {
    const form = event.target;
    if (!form.matches('[data-stop]')) return;
    event.preventDefault();
    const button = form.querySelector('button');
    const status = form.closest('li').querySelector('[data-status]');
    button.disabled = true;
    try {
      const response = await fetch(form.action, {
        method: 'POST', body: new URLSearchParams(new FormData(form)), headers: { Accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(6000)
      });
      if (!response.ok) status.textContent = 'Não foi possível parar: a tentativa já terminou ou está indisponível.';
    } catch {
      status.textContent = 'Resultado da parada incerto. Confira o estado antes de continuar.';
    } finally { button.disabled = false; }
  });

  async function refreshStates(again = true) {
    if (retired) return;
    try {
      if (!document.hidden) {
        const response = await fetch(root.dataset.states, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(4000) });
        if (response.status === 401 || response.status === 404) return;
        if (response.ok) for (const chat of await response.json()) {
          for (const badge of document.querySelectorAll('[data-chat-state="' + CSS.escape(chat.id) + '"]')) {
            badge.dataset.state = chat.state;
            badge.textContent = stateLabels[chat.state] ?? '';
          }
          if (chat.id === root.dataset.chat && composer) {
            const offline = chat.state === 'offline' || chat.state === 'revoked';
            composer.hidden = offline;
            root.querySelector('[data-offline]').hidden = !offline;
          }
        }
      }
    } catch { /* tenta de novo no próximo ciclo */ }
    if (again) setTimeout(refreshStates, 5000);
  }

  if (root) {
    for (const item of thread?.querySelectorAll('[data-agent-events]') ?? []) follow(item);
    toBottom();
    setTimeout(refreshStates, 5000);
    window.addEventListener('pagehide', () => {
      retired = true;
      for (const source of sources) source.close();
      for (const output of root.querySelectorAll('.agent-output')) output.replaceChildren();
      if (composer) composer.elements.prompt.value = '';
    });
    window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  }
}
