// "Ir para…" (Ctrl+K ou Cmd+K, e o botão): pula para canais, pessoas, comunidades e páginas. A lista vem do servidor ao abrir
// (só o que esta conta já pode ver) e é filtrada aqui. Nada fica guardado. Texto só entra na página por nós de texto.
{
  const make = (tag, attributes = {}, text = '') => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    if (text) node.textContent = text;
    return node;
  };
  const fold = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  let dialog, input, list, status, items = null, shown = [], chosen = 0, returnTo, request = 0;

  function build() {
    dialog = make('dialog', { class: 'goto', 'aria-labelledby': 'goto-title' });
    const title = make('h2', { id: 'goto-title' }, 'Ir para…');
    const close = make('button', { type: 'button', class: 'secondary' }, 'Fechar');
    input = make('input', { type: 'text', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'goto-list', 'aria-autocomplete': 'list',
      'aria-labelledby': 'goto-title', autocomplete: 'off', spellcheck: 'false', maxlength: '80', placeholder: 'Canal, pessoa, comunidade ou página' });
    list = make('ul', { id: 'goto-list', role: 'listbox', 'aria-labelledby': 'goto-title' });
    status = make('p', { role: 'status', class: 'goto-status' });
    const head = make('div', { class: 'goto-head' });
    head.append(title, close);
    dialog.append(head, input, list, status);
    close.onclick = () => dialog.close();
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener('close', () => { if (returnTo?.isConnected) returnTo.focus(); });
    input.addEventListener('input', render);
    input.addEventListener('keydown', event => {
      if (event.isComposing) return;
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (step) {
        event.preventDefault();
        if (shown.length) select((chosen + step + shown.length) % shown.length);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        if (shown[chosen]) go(shown[chosen]);
      } else if (event.key === 'Escape') {
        // Sem isto, o Esc também fecharia o menu lateral.
        event.preventDefault();
        event.stopPropagation();
        dialog.close();
      }
    });
    document.body.append(dialog);
  }

  function select(index) {
    chosen = index;
    [...list.querySelectorAll('[role="option"]')].forEach((option, at) => {
      option.setAttribute('aria-selected', String(at === chosen));
      if (at === chosen) {
        input.setAttribute('aria-activedescendant', option.id);
        option.scrollIntoView({ block: 'nearest' });
      }
    });
    if (!shown.length) input.removeAttribute('aria-activedescendant');
  }

  function render() {
    if (!items) return;
    const words = fold(input.value.trim().replace(/^[#@]/, '')).split(/\s+/).filter(Boolean);
    const found = items.filter(item => words.every(word => item.search.includes(word)));
    // Quem começa pelo que foi digitado vem primeiro; o resto mantém a ordem do servidor.
    const first = words[0] ?? '';
    found.sort((a, b) => Number(!a.start.startsWith(first)) - Number(!b.start.startsWith(first)));
    shown = found.slice(0, 50);
    list.replaceChildren(...shown.map((item, index) => {
      const option = make('li', { role: 'option', id: 'goto-option-' + index, 'aria-selected': 'false' });
      option.append(make('span', { class: 'goto-label' }, item.label), make('small', {}, item.hint ? item.group + ' · ' + item.hint : item.group));
      option.onclick = () => go(item);
      option.onmousemove = () => { if (chosen !== index) select(index); };
      return option;
    }));
    status.textContent = found.length ? found.length + (found.length === 1 ? ' resultado' : ' resultados') : 'Nada encontrado.';
    select(0);
  }

  function go(item) {
    dialog.close();
    if (item.href) return location.assign(item.href);
    const form = make('form', { method: 'post', action: item.post });
    for (const [name, value] of Object.entries(item.fields)) form.append(make('input', { type: 'hidden', name, value }));
    document.body.append(form);
    form.requestSubmit();
  }

  async function open() {
    if (!dialog) build();
    if (dialog.open) return;
    returnTo = document.activeElement;
    input.value = '';
    items = null;
    shown = [];
    list.replaceChildren();
    status.textContent = 'Carregando…';
    dialog.showModal();
    input.focus();
    const current = ++request;
    try {
      const response = await fetch('/goto.json', { credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (current !== request) return;
      items = data.items.map(item => ({ ...item, start: fold(item.label.replace(/^#/, '')), search: fold(item.label + ' ' + (item.hint ?? '') + ' ' + item.group) }));
      render();
    } catch {
      if (current === request) status.textContent = 'Não foi possível carregar a lista. Feche e tente de novo.';
    }
  }

  document.addEventListener('keydown', event => {
    if (event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.isComposing || event.defaultPrevented) return;
    // No Mac, Ctrl+K num campo de texto apaga até o fim da linha: fica com o campo.
    const field = event.target instanceof HTMLElement && (event.target.isContentEditable || ['INPUT', 'TEXTAREA'].includes(event.target.tagName));
    if (mac && !event.metaKey && field) return;
    event.preventDefault();
    void open();
  });
  document.addEventListener('click', event => { if (event.target.closest?.('[data-goto]')) void open(); });
  document.documentElement.setAttribute('data-goto-ready', '');
  if (!document.querySelector('[data-goto]')) {
    const header = document.querySelector('main header');
    header?.append(make('button', { type: 'button', class: 'goto-open secondary', 'data-goto': '' }, 'Ir para…'));
  }
}
