// Imported Feed sections are replaced in-place, so confirmation must be delegated.
document.addEventListener('submit', event => {
  const reason = event.target.dataset.confirm;
  if (reason && !window.confirm(reason)) event.preventDefault();
}, true);

const address = document.querySelector('[data-bridge-origin]');
if (address && !document.querySelector('.pair-panel .warning')) address.textContent = location.origin;

function watchPairing(panel) {
  const input = panel.querySelector('input');
  const code = panel.querySelector('.pair-code');
  const copy = panel.querySelector('[data-copy]');
  const feedback = panel.querySelector('[data-copied]');
  const state = panel.querySelector('[data-state]');
  const clock = panel.querySelector('time');
  const generate = document.querySelector('.pair-panel form button:not([type=button])');
  let end = Number(panel.dataset.expires);
  let closed = false;
  let timeout;
  generate.disabled = true;
  panel.scrollIntoView({ block: 'nearest' });
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(input.value);
      feedback.textContent = 'Código copiado';
    } catch {
      feedback.textContent = 'Selecione o código e copie sem os espaços.';
    }
  };

  function finish(label) {
    closed = true;
    clearInterval(interval);
    clearTimeout(timeout);
    code.remove();
    copy.remove();
    input.value = '';
    feedback.textContent = clock.textContent = '';
    state.textContent = label;
    clock.remove();
    generate.disabled = false;
    generate.textContent = 'Gerar novo código';
  }

  function countdown() {
    const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    clock.textContent = 'Expira em ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
    copy.disabled = !left;
    code.hidden = !left;
  }
  const interval = setInterval(countdown, 1000);
  async function poll() {
    try {
      const response = await fetch(panel.dataset.pair, {
        method: 'POST', body: new URLSearchParams({ code: input.value }),
        redirect: 'error', signal: AbortSignal.timeout(6000)
      });
      if (closed) return;
      if ([401,403,404].includes(response.status)) return finish('Acesso indisponível. Entre novamente.');
      if (!response.ok) throw new Error();
      const { remaining } = await response.json();
      if (closed) return;
      if (remaining === null) return finish('Pareamento concluído. Atualize a lista para ver o dispositivo.');
      if (!Number.isInteger(remaining)) throw new Error();
      if (remaining <= 0) return finish('Código expirado.');
      end = Date.now() + remaining * 1000;
      state.textContent = 'Aguardando o Bridge…';
      countdown();
    } catch {
      if (closed) return;
      if (Date.now() >= end) return finish('Prazo encerrado. Atualize a lista para confirmar o resultado.');
      state.textContent = 'Sem confirmação do servidor. Tentando novamente…';
    }
    timeout = setTimeout(poll, Math.max(500, Math.min(4000, end - Date.now())));
  }
  window.addEventListener('pagehide', () => finish('Atualize a lista para conferir o resultado.'), { once: true });
  countdown();
  void poll();
}

const pairing = document.querySelector('[data-pair]');
if (pairing) watchPairing(pairing);

const feed = document.querySelector('.feed');
feed?.addEventListener('click', async event => {
  const copy = event.target.closest('[data-copy-url]');
  if (!copy) return;
  const url = copy.closest('article').querySelector('input[name=url]').value;
  const feedback = copy.nextElementSibling;
  try {
    await navigator.clipboard.writeText(url);
    feedback.textContent = 'Link copiado';
  } catch {
    feedback.textContent = url;
  }
});
feed?.addEventListener('submit', async event => {
  const form = event.target;
  if (!form.matches('.publish form, .post form')) return;
  event.preventDefault();
  const feedback = feed.querySelector('[data-feedback]');
  const button = event.submitter ?? form.querySelector('button');
  const fields = new FormData(form, button);
  const favorite = button.name === 'favorite';
  // Clearing the import status above the list shifts the viewport on favorite changes.
  if (!favorite) feedback.textContent = '';
  const label = button.textContent;
  button.disabled = true;
  button.textContent = favorite ? 'Salvando…' : 'Importando…';
  try {
    const response = await fetch(form.action, {
      method: 'POST', body: form.enctype === 'multipart/form-data' ? fields : new URLSearchParams(fields), signal: AbortSignal.timeout(15000)
    });
    if (favorite && response.ok && response.redirected && new URL(response.url).pathname === '/feed') {
      const on = button.value === '1';
      button.setAttribute('aria-pressed', String(on));
      button.value = on ? '0' : '1';
      button.textContent = on ? '★ Remover favorito' : '☆ Favoritar';
      if (!on && feed.querySelector('[name=favorites]').checked) {
        form.closest('.post').remove();
        if (!feed.querySelector('.post')) feedback.textContent = 'Nenhum favorito nesta página.';
      }
      return;
    }
    if (favorite || ![200,400,413].includes(response.status)) throw new Error();
    const page = new DOMParser().parseFromString(await response.text(), 'text/html');
    const result = page.querySelector('[data-feedback]');
    if (!result) throw new Error();
    if (response.ok) {
      feed.replaceChildren(...page.querySelector('.feed').children);
      window.history.replaceState(null, '', '/feed');
      enhanceFiles(feed);
      feed.querySelector('.publish').open = false;
      feed.querySelector('h2').scrollIntoView({ block: 'nearest' });
    } else {
      feedback.textContent = result.textContent + ' Corrija o XML e tente novamente.';
      button.textContent = 'Tentar novamente';
      feedback.scrollIntoView({ block: 'nearest' });
    }
  } catch {
    button.textContent = 'Tentar novamente';
    button.title = label;
    feedback.textContent = 'Falha ao atualizar. Confira a conexão e tente novamente.';
  } finally {
    button.disabled = false;
  }
});

const copyProfile = document.querySelector('[data-copy-profile]');
if (copyProfile) {
  const code = document.getElementById('public-code');
  const status = document.querySelector('[data-copy-status]');
  copyProfile.hidden = false;
  copyProfile.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code.value);
      status.textContent = 'Código copiado.';
    } catch {
      code.focus();
      code.select();
      status.textContent = 'Código selecionado. Use o comando Copiar do dispositivo.';
    }
  });
}

// Collapsible sidebar sections remember open/closed state on this device only.
document.addEventListener('toggle', event => {
  const key = event.target.dataset?.remember;
  if (!key || event.target.tagName !== 'DETAILS') return;
  try { localStorage.setItem(key, event.target.open ? '1' : '0'); } catch { /* storage blocked */ }
}, true);

// Escape fecha o <details> aberto que contém o foco e devolve o foco ao summary. Grupos estruturais (canais, arquivos
// de skill) ficam de fora. Em captura, para que a gaveta lateral não feche junto com o menu.
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
  const open = document.activeElement?.closest?.('details[open]:not(.channel-group):not(.skill-file)');
  const summary = open && [...open.children].find(child => child.tagName === 'SUMMARY');
  if (!open || !summary) return;
  open.open = false;
  summary.focus();
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);

// Uma falha de transporte não confirma o fim da operação.
const activity = document.querySelector('[data-remote-activity]');
if (activity) {
  let previous;
  async function refreshActivity() {
    try {
      if (document.hidden) return;
      const response = await fetch('/settings/remote-status', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error();
      const items = await response.json();
      const snapshot = JSON.stringify(items);
      if (snapshot === previous) return;
      activity.replaceChildren(...items.map(item => {
        const banner = document.createElement('div');
        banner.className = 'account-banner account-banner-warning';
        const link = document.createElement('a');
        link.href = '/devices?workspace=' + encodeURIComponent(item.id);
        link.textContent = 'Ver detalhes e revogar acesso';
        banner.append('Controle remoto ativo · ' + item.name + ' ', link);
        return banner;
      }));
      previous = snapshot;
    } catch {
      previous = undefined;
      activity.textContent = 'Não foi possível confirmar a atividade remota. Verifique a conexão e a sessão.';
    } finally {
      setTimeout(refreshActivity, 10000);
    }
  }
  setTimeout(refreshActivity, 10000);
}

// Campo de arquivo em português. O <input> continua sendo o controle real (foco, teclado, leitor de tela e envio), só
// transparente sobre o desenho. Sem script, vale o campo nativo do navegador.
function enhanceFiles(root) {
  for (const input of root.querySelectorAll('input[type="file"]:not([data-enhanced])')) {
    input.dataset.enhanced = '';
    const box = document.createElement('span');
    box.className = 'file-control';
    const button = document.createElement('span');
    button.className = 'file-button';
    button.textContent = 'Escolher arquivo';
    button.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'file-name';
    name.setAttribute('role', 'status');
    const show = () => { name.textContent = [...input.files].map(file => file.name).join(', ') || 'Nenhum arquivo escolhido'; };
    input.before(box);
    box.append(button, name, input);
    input.addEventListener('change', show);
    input.form?.addEventListener('reset', () => setTimeout(show));
    show();
  }
}
enhanceFiles(document);
