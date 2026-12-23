// Tela "A IA deste computador" do app: mostra o estado do Bridge e faz pedidos ao aplicativo. Quem confirma é a janela dele.
{
  const panel = document.querySelector('[data-desktop-bridge]');
  const desktop = window.talkbyteDesktop;
  if (panel) {
    const find = name => panel.querySelector(`[data-desktop-${name}]`);
    const [status, failure, linkForm, models, toggle, unlink] = ['status', 'error', 'link', 'models', 'toggle', 'unlink'].map(find);
    const select = models.querySelector('select');
    const messages = {
      starting: 'Iniciando o Bridge…',
      unpaired: 'Este computador ainda não está ligado.',
      off: 'Computador ligado, IA pausada. Nada é atendido.',
      'no-ollama': 'O Ollama não respondeu neste computador. Instale em ollama.com, abra-o e volte aqui.',
      'no-model': 'O Ollama está aberto, mas sem o modelo escolhido. Baixe um modelo no próprio Ollama ou escolha outro.',
      ready: 'IA ligada. Os pedidos abrem uma janela para você aprovar.',
      revoked: 'O acesso deste computador foi revogado. Ligue de novo para voltar a usar.',
      failed: 'O Bridge parou várias vezes e não foi reiniciado. Escolha Tentar de novo.',
      'credential-error': 'A credencial guardada não pôde ser lida. Desligue este computador e ligue de novo.'
    };
    let enabled = true;
    const render = state => {
      const linked = state.paired || state.state === 'off';
      const found = state.ollama ? '' : ' O Ollama não foi encontrado: instale-o em ollama.com antes (o TalkByte não baixa nada).';
      status.textContent = messages[state.state] + (state.state === 'unpaired' ? found : '');
      linkForm.hidden = !['unpaired', 'revoked'].includes(state.state);
      unlink.hidden = !(linked || ['revoked', 'credential-error', 'failed'].includes(state.state));
      toggle.hidden = !(linked || ['no-ollama', 'no-model', 'failed'].includes(state.state));
      enabled = state.state !== 'off';
      toggle.textContent = state.state === 'failed' ? 'Tentar de novo' : enabled ? 'Pausar a IA' : 'Retomar a IA';
      if (state.state === 'failed') enabled = false;
      models.hidden = !linked || !state.models.length;
      if (document.activeElement !== select) {
        select.replaceChildren(...state.models.map(name => new Option(name, name, false, name === state.model)));
        if (!state.models.includes(state.model)) select.selectedIndex = -1;
      }
    };
    const run = async request => {
      try {
        const reply = await request();
        if (reply.status) render(reply.status);
        return reply.error ?? '';
      } catch {
        return 'O aplicativo recusou o pedido. Reabra o TalkByte.';
      }
    };
    const act = async request => {
      failure.textContent = '';
      failure.textContent = await run(request);
    };
    if (!desktop) {
      status.textContent = 'Disponível só dentro do aplicativo de computador.';
    } else {
      const refresh = async () => {
        if (!document.hidden) await run(() => desktop.status());
        setTimeout(refresh, 2000);
      };
      select.addEventListener('change', () => void act(() => desktop.setModel(select.value)));
      toggle.addEventListener('click', () => void act(() => desktop.setEnabled(!enabled)));
      unlink.addEventListener('click', () => void act(() => desktop.unlink()));
      const code = panel.dataset.code;
      // O clique em "Ligar este computador" gera o código no servidor; a janela do aplicativo pede a confirmação.
      void (code ? act(() => desktop.link(code)) : Promise.resolve()).then(refresh);
    }
  }
}
