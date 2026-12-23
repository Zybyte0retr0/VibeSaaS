// Avisos de limite: contador e sala ao vivo (SSE), alerta do navegador por consentimento e inscrição Web Push.
// Nada de conversa passa por aqui. O alerta usa texto fixo; a lista usa só nós de texto.
(() => {
  const status = document.querySelector('[data-alerts]');
  const account = document.querySelector('[data-account]')?.dataset.account ?? '';
  const enable = document.querySelector('[data-notify]');
  const permission = document.querySelector('[data-permission]');
  const push = document.querySelector('[data-push]');
  const pushStatus = document.querySelector('[data-push-status]');
  const desktop = window.talkbyteDesktop;
  const consentKey = 'talkbyte.browser-notices';
  const lastKey = 'talkbyte.last-notice';
  const windows = { session: 'de sessão', daily: 'diário', weekly: 'semanal', monthly: 'mensal' };
  const format = value => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(value));

  const supported = () => window.isSecureContext && 'Notification' in window;
  const consented = () => {
    try { return supported() && Notification.permission === 'granted' && localStorage.getItem(consentKey) === account; }
    catch { return false; }
  };
  function showConsent() {
    if (!enable) return;
    const blocked = supported() && Notification.permission === 'denied';
    enable.disabled = !supported() || blocked;
    enable.textContent = consented() ? 'Desativar notificações neste aparelho' : 'Ativar notificações neste aparelho';
    if (permission) {
      permission.textContent = !supported() ? 'Alertas indisponíveis neste navegador.'
        : blocked ? 'Notificações bloqueadas pelo navegador.' : consented() ? 'Notificações ativas neste navegador.' : '';
    }
  }
  // A permissão do navegador só é pedida por este clique, nunca ao abrir a página.
  enable?.addEventListener('click', async () => {
    try {
      if (consented()) localStorage.removeItem(consentKey);
      else if (Notification.permission === 'granted' || await Notification.requestPermission() === 'granted') localStorage.setItem(consentKey, account);
      await desktop?.setNoticeConsent(consented() ? account : '');
    } catch { /* armazenamento indisponível: continua desativado */ }
    showConsent();
  });
  window.addEventListener('storage', showConsent);
  showConsent();
  // App de computador: o endereço local muda a cada abertura e leva o localStorage junto; o sim fica guardado pelo aplicativo.
  void desktop?.noticeConsent().then(saved => {
    try { if (saved.consent && saved.consent === account) localStorage.setItem(consentKey, account); } catch { /* sem armazenamento */ }
    showConsent();
  }).catch(() => {});

  const subscription = async () => 'serviceWorker' in navigator && 'PushManager' in window
    ? (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() : null;

  if (push) {
    const say = text => { if (pushStatus) pushStatus.textContent = text; };
    const show = async () => {
      push.textContent = await subscription().catch(() => null) ? 'Desativar push neste aparelho' : 'Ativar push neste aparelho';
    };
    if (!supported() || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      push.disabled = true;
      say('Push indisponível neste navegador.');
    } else void show();
    push.addEventListener('click', async () => {
      push.disabled = true;
      try {
        const current = await subscription();
        if (current) {
          await post('/settings/push/remove', { endpoint: current.endpoint });
          await current.unsubscribe();
          say('Push desativado neste aparelho.');
        } else {
          if (await Notification.requestPermission() !== 'granted') throw new Error();
          const registration = await navigator.serviceWorker.register('/pwa-offline.js', { updateViaCache: 'none' });
          await navigator.serviceWorker.ready;
          const bytes = Uint8Array.from(atob(push.dataset.push.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
          const created = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
          try { await post('/settings/push/subscribe', { endpoint: created.endpoint }); }
          catch (error) { await created.unsubscribe(); throw error; }
          location.reload();
          return;
        }
      } catch {
        say('Não foi possível alterar o push neste aparelho.');
      }
      push.disabled = false;
      void show();
    });
  }

  async function post(path, fields) {
    const response = await fetch(path, { method: 'POST', body: new URLSearchParams(fields), redirect: 'error',
      headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error();
  }

  if (!status) return;
  const counters = () => document.querySelectorAll('[data-unread]');
  const list = document.querySelector('[data-notice-list]');
  const url = new URL(status.dataset.alerts, location.href);
  let cursor = Number(status.dataset.cursor) || 0;
  let source;
  let timer;

  const setUnread = value => {
    for (const node of counters()) { node.textContent = String(value); if (node.tagName === 'B') node.hidden = !value; }
    const all = document.querySelector('[data-read-all]');
    if (all) all.hidden = !value;
  };

  function addToList(item) {
    if (!list || list.querySelector(`[data-notice="${CSS.escape(item.id)}"]`)) return;
    list.querySelector('[data-notice-empty]')?.remove();
    const make = (tag, className, text = '') => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      node.textContent = text;
      return node;
    };
    const time = (label, value) => {
      const node = make('span', '', label + ' ');
      const at = make('time', '', format(value));
      at.dateTime = new Date(value).toISOString();
      node.append(at);
      return node;
    };
    const row = make('li', 'ai-message notice-card');
    row.dataset.notice = item.id;
    row.dataset.unreadItem = 'true';
    const limit = Object.hasOwn(windows, item.window) ? 'Limite ' + windows[item.window] : 'Limite';
    row.append(make('h2', '', item.kind === 'restored' ? limit + ' restabelecido · confirmado' : 'Lembrete: ' + limit.toLowerCase() + ' · estimado'),
      make('p', 'notice-source', [item.provider, item.model, item.device].join(' · ')));
    if (item.kind !== 'restored') row.append(make('p', 'notice-source', 'O horário de reset informado passou, sem confirmação.'));
    const times = make('p', 'notice-times');
    times.append(time('Avisado em', item.at), ...(item.resetAt ? [time('Reset informado', item.resetAt)] : []));
    row.append(times);
    const form = document.createElement('form');
    form.method = 'post';
    form.action = '/agent/read' + url.search.replace(/&.*$/, '');
    const id = document.createElement('input');
    id.type = 'hidden';
    id.name = 'id';
    id.value = item.id;
    const button = document.createElement('button');
    button.className = 'secondary';
    button.textContent = 'Marcar como lido';
    form.append(id, button);
    row.append(form);
    list.prepend(row);
    const upto = document.querySelector('[data-upto]');
    if (upto) upto.value = String(item.seq);
  }

  // Um alerta por aviso entre as abas. Com push ativo neste navegador, o service worker já avisa.
  async function alertOnce(id) {
    if (!consented() || !navigator.locks || await subscription().catch(() => null)) return;
    await navigator.locks.request(consentKey, () => {
      if (localStorage.getItem(lastKey) === id || !consented()) return;
      localStorage.setItem(lastKey, id);
      const alert = new Notification('TalkByte', { body: 'Há um novo aviso das IAs', tag: id });
      alert.onclick = () => { alert.close(); window.focus(); location.assign('/notices'); };
    });
  }

  function open() {
    clearTimeout(timer);
    url.searchParams.set('after', String(cursor));
    source = new LiveSource(url);
    source.addEventListener('notice', event => {
      const item = JSON.parse(event.data);
      cursor = Number(event.lastEventId);
      setUnread(item.unread);
      addToList(item);
      // Na própria sala o cartão novo já aparece: o texto fica só para o leitor de tela.
      status.classList.toggle('sr-only', Boolean(list));
      status.textContent = list ? 'Novo aviso de limite.' : 'Novo aviso de limite. Abra Avisos de limites para consultar.';
      if (item.alert) void alertOnce(item.id);
    });
    source.addEventListener('state', event => setUnread(JSON.parse(event.data).unread));
    // Falha definitiva (sessão, limite de conexões ou cursor recusado): confere por consulta e reabre mais tarde.
    source.onerror = () => {
      if (source.readyState !== EventSource.CLOSED) return;
      timer = setTimeout(recover, 15000);
    };
  }

  async function recover() {
    try {
      const response = await fetch(status.dataset.list, { redirect: 'error', signal: AbortSignal.timeout(4000) });
      if (response.status === 401 || response.status === 404) return;
      if (!response.ok) throw new Error();
      const items = await response.json();
      setUnread(items.filter(item => item.unread).length);
      cursor = Math.min(cursor, items[0]?.seq ?? 0);
    } catch {
      status.classList.remove('sr-only');
      status.textContent = 'Não foi possível atualizar os avisos.';
    }
    open();
  }

  window.addEventListener('pagehide', () => { clearTimeout(timer); source?.close(); });
  window.addEventListener('pageshow', event => { if (event.persisted) open(); });
  open();
})();
