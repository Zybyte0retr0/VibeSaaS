// Reações nas salas e nos fios das comunidades: a mesma lista fechada de apps/web/src/reaction-codes.ts (um teste confere os dois lados).
// Só nós de texto e formulários nativos. Só contagens: nunca quem reagiu. O servidor decide e confere de novo cada alternância.
// Os formulários do servidor já funcionam sem script; aqui só se evita recarregar a página e se aplicam os eventos ao vivo.
// Escopo próprio: live.js e community.js já declaram nomes globais como `history`, `status` e `feed`. Os três nomes
// `community…` abaixo são usados por community.js e community-thread.js para montar a barra igual à da página.
(() => {
  const feed = document.querySelector('.community-history');
  const catalog = [
    ['up', '\u{1F44D}', 'Curtir'], ['heart', '\u2764\uFE0F', 'Amei'], ['laugh', '\u{1F602}', 'Engraçado'],
    ['party', '\u{1F389}', 'Comemorar'], ['eyes', '\u{1F440}', 'Estou vendo'], ['done', '\u2705', 'Feito']
  ];
  const known = new Map(catalog.map(item => [item[0], item]));
  const reasons = [['spam', 'Spam'], ['abuse', 'Abuso'], ['harassment', 'Assédio'], ['illegal', 'Conteúdo ilegal'], ['other', 'Outro']];

  const node = (tag, text = '', className = '') => {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
  };
  const people = count => count + (count === 1 ? ' pessoa' : ' pessoas');
  const hidden = (name, value) => {
    const input = node('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    return input;
  };
  function post(action, fields, confirm) {
    const item = node('form');
    item.method = 'post';
    item.action = action;
    if (confirm) item.dataset.confirm = confirm;
    for (const [name, value] of fields) item.append(hidden(name, value));
    return item;
  }

  function form(base, kind, id, [code, glyph, label], count, mine) {
    const item = post(base + '/reactions', [['kind', kind], ['id', id], ['code', code]]);
    item.className = 'react-form';
    item.dataset.code = code;
    const button = node('button', '', 'reaction');
    button.title = label;
    if (count === undefined) button.setAttribute('aria-label', label);
    else {
      button.setAttribute('aria-pressed', String(mine));
      button.setAttribute('aria-label', label + ', ' + people(count));
    }
    const face = node('span', glyph);
    face.setAttribute('aria-hidden', 'true');
    button.append(face);
    if (count !== undefined) button.append(node('span', String(count), 'count'));
    item.append(button);
    return item;
  }

  window.communityReactMenu = (base, kind, id) => {
    const menu = node('details', '', 'react-add');
    const summary = node('summary', '+');
    summary.setAttribute('aria-label', 'Adicionar reação');
    summary.title = 'Reagir';
    const choices = node('div', '', 'react-menu');
    for (const item of catalog) choices.append(form(base, kind, id, item));
    menu.append(summary, choices);
    return menu;
  };
  window.communityRemove = (action, confirm) => {
    const item = post(action, [], confirm);
    item.append(node('button', 'Remover', 'secondary danger msg-action'));
    return item;
  };
  window.communityReport = (base, field, id, account, author) => {
    const details = node('details', '', 'msg-tools');
    const report = post(base + '/reports', [[field, id]]);
    const label = node('label', 'Motivo');
    const select = node('select');
    select.name = 'reason';
    for (const [value, text] of reasons) {
      const option = node('option', text);
      option.value = value;
      select.append(option);
    }
    label.append(select);
    report.append(label, node('button', 'Enviar denúncia', 'secondary'));
    const panel = node('div', '', 'msg-panel');
    panel.append(report);
    details.append(node('summary', 'Denunciar'), panel);
    const block = post('/community-blocks', [['account', account], ['action', 'block'], ['back', base]],
      `Bloquear ${author}? Você deixará de ver as mensagens dessa pessoa.`);
    block.append(node('button', 'Bloquear', 'secondary msg-action'));
    return [details, block];
  };

  if (feed) {
    const base = feed.dataset.base ?? '';
    const kind = feed.classList.contains('community-replies') ? 'reply' : 'message';
    const interactive = feed.hasAttribute('data-react');
    const notice = document.querySelector('.community-status');
    const lists = new Map();

    // Só as contagens: o "+" mora na barra de ações.
    function bar(id, list) {
      const shown = catalog.filter(item => list.some(entry => entry.code === item[0] && entry.count > 0));
      if (!shown.length) return null;
      const group = node('div', '', 'reactions');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', 'Reações');
      for (const item of shown) {
        const entry = list.find(value => value.code === item[0]);
        if (interactive) {
          group.append(form(base, kind, id, item, entry.count, entry.mine === true));
          continue;
        }
        const chip = node('span', '', 'reaction');
        chip.setAttribute('role', 'img');
        chip.setAttribute('aria-label', item[2] + ', ' + entry.count);
        chip.title = item[2];
        chip.dataset.code = item[0];
        const face = node('span', item[1]);
        face.setAttribute('aria-hidden', 'true');
        chip.append(face, node('span', String(entry.count), 'count'));
        group.append(chip);
      }
      return group;
    }

    // Refaz as contagens do artigo a partir do estado guardado; ficam logo depois do texto.
    function render(article) {
      const message = article.querySelector('.message');
      if (!message || !message.querySelector(':scope > p:not(.removed)')) { message?.querySelector('.reactions')?.remove(); return; }
      const old = message.querySelector('.reactions');
      const focused = old?.contains(document.activeElement) ? document.activeElement.closest('.react-form')?.dataset.code : undefined;
      const next = bar(article.dataset.id, lists.get(article.dataset.id) ?? []);
      if (!next) { old?.remove(); return; }
      if (old) old.replaceWith(next);
      else message.insertBefore(next, message.querySelector(':scope > .thread-link, :scope > .msg-bar'));
      if (focused) next.querySelector(`[data-code="${focused}"] button`)?.focus({ preventScroll: true });
    }

    // Estado inicial: o que o servidor desenhou.
    const drawn = article => {
      const list = [];
      for (const item of article.querySelectorAll('.reactions > .react-form, .reactions > .reaction')) {
        const code = item.dataset?.code ?? '';
        const count = item.querySelector('.count');
        if (!known.has(code) || !count) continue;
        list.push({ code, count: Number(count.textContent), mine: item.querySelector('[aria-pressed="true"]') !== null });
      }
      return list;
    };
    for (const article of feed.querySelectorAll('article[data-id]')) lists.set(article.dataset.id, drawn(article));
    // Página antiga recém-carregada: aprende as marcas desta conta; contagem que chegou ao vivo antes dela prevalece.
    feed.addEventListener('older-loaded', event => {
      for (const article of event.detail) {
        const server = drawn(article);
        const early = lists.get(article.dataset.id);
        lists.set(article.dataset.id, early ? early.map(item => ({ ...item, mine: server.some(value => value.code === item.code && value.mine) })) : server);
        if (early) render(article);
      }
    });

    // Artigos recebidos ao vivo ou refeitos pelo script da página (edição) ganham a barra de volta.
    new MutationObserver(records => {
      const seen = new Set();
      for (const record of records) {
        for (const added of record.addedNodes) {
          const article = added.nodeType === 1 ? added.closest?.('article[data-id]') ?? added.querySelector?.('article[data-id]') : null;
          if (article && !seen.has(article)) seen.add(article);
        }
      }
      for (const article of seen) {
        if (article.querySelector('.message .reactions')) continue;
        if ((lists.get(article.dataset.id) ?? []).length) render(article);
      }
    }).observe(feed, { childList: true, subtree: true });

    // Evento ao vivo (só contagens): mantém as marcas desta conta, que o evento não traz.
    feed.addEventListener('community-reactions', event => {
      const change = event.detail;
      if (!change || change.kind !== kind || !Array.isArray(change.reactions)) return;
      const previous = lists.get(String(change.id)) ?? [];
      lists.set(String(change.id), change.reactions.filter(item => known.has(item.code) && Number(item.count) > 0)
        .map(item => ({ code: item.code, count: Number(item.count), mine: previous.some(value => value.code === item.code && value.mine) })));
      const article = feed.querySelector(`article[data-id="${CSS.escape(String(change.id))}"]`);
      if (article) render(article);
    });

    feed.addEventListener('submit', async event => {
      const target = event.target.closest?.('.react-form');
      if (!target || !interactive) return;
      event.preventDefault();
      const article = target.closest('article');
      const buttons = article.querySelectorAll('.react-form button');
      const fromMenu = target.closest('.react-add');
      const chip = fromMenu ? undefined : target.dataset.code;
      buttons.forEach(button => { button.disabled = true; });
      try {
        const response = await fetch(target.action, {
          method: 'POST', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(8000),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(new FormData(target))
        });
        if (response.status === 429) throw new Error('Muitas reações em pouco tempo. Aguarde um minuto.');
        if (response.status === 403) throw new Error('Você não pode reagir agora. Verifique se está silenciado.');
        if (!response.ok) throw new Error('Não foi possível reagir a esta mensagem.');
        const data = await response.json();
        if (notice) notice.textContent = '';
        lists.set(article.dataset.id, (Array.isArray(data.reactions) ? data.reactions : []).filter(item => known.has(item.code) && Number(item.count) > 0)
          .map(item => ({ code: item.code, count: Number(item.count), mine: item.mine === true })));
        render(article);
        buttons.forEach(button => { button.disabled = false; });
        // Da lista: fecha a lista (e a folha) e devolve o foco a quem a abriu. Da contagem: o foco fica nela.
        if (fromMenu) {
          fromMenu.open = false;
          const sheet = article.querySelector('.msg-actions');
          try { if (sheet?.matches(':popover-open')) sheet.hidePopover(); } catch { /* navegador sem popover */ }
          const more = article.querySelector('.msg-more');
          (more?.offsetParent ? more : fromMenu.querySelector('summary')).focus({ preventScroll: true });
        } else article.querySelector(`.reactions [data-code="${chip}"] button`)?.focus({ preventScroll: true });
      } catch (error) {
        if (notice) notice.textContent = error instanceof Error && /^(Muitas|Você)/.test(error.message) ? error.message : 'Não foi possível reagir a esta mensagem.';
        buttons.forEach(button => { button.disabled = false; });
      }
    });
  }
})();
