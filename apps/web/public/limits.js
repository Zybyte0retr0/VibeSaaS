const inbox = document.querySelector('[data-alerts]');
const noticeScope = inbox.dataset.noticeScope;
const preferenceForm = document.querySelector('[data-preferences]');
const enable = document.querySelector('[data-notify]');
const permissionStatus = document.querySelector('[data-permission]');
const channelKey = 'talkbyte.browser-notices';
const lastKey = 'talkbyte.last-notice';
let latest = inbox.dataset.latest;
let accountAlerts = false;
// Desktop app: one native channel per installation, decided by the main process.
const desktop = window.talkbyteDesktop;
const pushKey = 'talkbyte.push';
const installKey = 'talkbyte.installation';

// Web Push (installed PWA or browser with a service worker): one channel per installation.
function pushActive() {
  try { return !desktop && localStorage.getItem(pushKey) === noticeScope; } catch { return false; }
}
async function pushRegistration() {
  if (desktop || !('serviceWorker' in navigator)) return;
  const config = await fetch('/api/push/config', { headers: { 'X-Notification-Scope': noticeScope }, redirect: 'error',
    signal: AbortSignal.timeout(4000) });
  if (!config.ok) return;
  const registration = await Promise.race([navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error('sw')), 5000))]);
  return registration.pushManager ? { registration, key: (await config.json()).publicKey } : undefined;
}
function installation() {
  let id = localStorage.getItem(installKey);
  if (!id) localStorage.setItem(installKey, id = crypto.randomUUID());
  return id;
}
async function startPush() {
  const push = await pushRegistration().catch(() => undefined);
  if (!push) return;
  const raw = Uint8Array.from(atob(push.key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const subscription = await push.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
  const { endpoint, keys } = subscription.toJSON();
  await noticeRequest('/api/push/subscribe', { method: 'POST',
    body: new URLSearchParams({ installation: installation(), endpoint, p256dh: keys.p256dh, auth: keys.auth }) });
  localStorage.setItem(pushKey, noticeScope);
}
async function stopPush() {
  if (localStorage.getItem(pushKey) === null) return;
  localStorage.removeItem(pushKey);
  const push = await pushRegistration().catch(() => undefined);
  await (await push?.registration.pushManager.getSubscription())?.unsubscribe();
  await noticeRequest('/api/push/unsubscribe', { method: 'POST', body: new URLSearchParams({ installation: installation() }) })
    .catch(() => {});
}

async function noticeRequest(path, options = {}) {
  const response = await fetch(path, {
    ...options, headers: { 'X-Notification-Scope': noticeScope },
    redirect: 'error', signal: AbortSignal.timeout(4000)
  });
  if (!response.ok || response.headers.get('X-Notification-Scope') !== noticeScope) throw new Error();
  return response;
}

async function loadPreferences() {
  return (await noticeRequest('/api/notification-preferences')).json();
}

function browserEnabled() {
  try {
    if (desktop) return localStorage.getItem(channelKey) === noticeScope;
    return window.isSecureContext && 'Notification' in window && Notification.permission === 'granted'
      && localStorage.getItem(channelKey) === noticeScope;
  } catch {
    return false;
  }
}

function showPermission() {
  const active = browserEnabled();
  const supported = desktop ? Boolean(navigator.locks) : window.isSecureContext && 'Notification' in window && navigator.locks;
  const denied = !desktop && supported && Notification.permission === 'denied';
  enable.disabled = !active && (!supported || !accountAlerts || denied);
  enable.textContent = active ? 'Desativar notificações neste aparelho' : 'Ativar notificações neste aparelho';
  permissionStatus.textContent = !supported ? 'Alertas indisponíveis neste navegador.'
    : denied ? 'Notificações bloqueadas pelo navegador.'
    : !accountAlerts ? 'Ative e salve os avisos de limite na conta para receber alertas.'
    : active ? (desktop ? 'Notificações ativas neste aplicativo.' : 'Notificações ativas neste navegador.') : '';
}

if (preferenceForm) {
  const status = preferenceForm.querySelector('[data-pref-status]');
  const fields = preferenceForm.querySelector('fieldset');
  const switches = fields.querySelectorAll('input[type=checkbox]');
  if (location.hash === '#notifications') preferenceForm.closest('details').open = true;
  loadPreferences().then(values => {
    for (const field of switches) field.checked = values[field.name];
    accountAlerts = values.limitNotices;
    fields.disabled = false;
    showPermission();
  }).catch(() => { status.textContent = 'Não foi possível carregar as preferências. Reabra a sala.'; });

  preferenceForm.addEventListener('submit', async event => {
    event.preventDefault();
    const body = new URLSearchParams();
    for (const field of switches) body.set(field.name, String(field.checked));
    fields.disabled = true;
    try {
      await noticeRequest('/api/notification-preferences', { method:'PUT', body });
      accountAlerts = body.get('limitNotices') === 'true';
      showPermission();
      status.textContent = 'Preferências salvas.';
    } catch {
      status.textContent = 'Não foi possível confirmar as preferências. Reabra a sala.';
    } finally {
      fields.disabled = false;
    }
  });
  window.addEventListener('storage', showPermission);
  enable.addEventListener('click', async () => {
    enable.disabled = true;
    try {
      if (browserEnabled()) {
        localStorage.removeItem(channelKey);
        await stopPush();
      } else if (desktop) {
        if ((await loadPreferences()).limitNotices) localStorage.setItem(channelKey, noticeScope);
      } else {
        const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
        if (permission === 'granted' && (await loadPreferences()).limitNotices) {
          localStorage.setItem(channelKey, noticeScope);
          await startPush().catch(() => { permissionStatus.textContent = 'Push indisponível; alertas só com a sala aberta.'; });
        }
      }
      showPermission();
    } catch {
      showPermission();
      permissionStatus.textContent = 'Não foi possível alterar os alertas neste navegador.';
    }
  });
}

// Share one opaque notice id across tabs. Never persist chat or device details.
async function alertOnce(id) {
  if (!browserEnabled() || !navigator.locks) return;
  await navigator.locks.request(channelKey, async () => {
    if (localStorage.getItem(lastKey) === id) return;
    const prefs = await loadPreferences();
    if (!prefs.limitNotices || !browserEnabled() || latest !== id) return;
    localStorage.setItem(lastKey, id);
    if (pushActive()) return;
    if (desktop) {
      desktop.notify(id);
      return;
    }
    const alert = new Notification('Há um novo aviso das IAs', { tag:id });
    alert.onclick = async () => {
      alert.close();
      await openNotices();
    };
  });
}

// Open the room only after the session that showed the alert is still the current one.
async function openNotices() {
  try {
    await loadPreferences();
    window.focus();
    location.assign('/notices');
  } catch {
    inbox.textContent = 'Reabra a sala para validar sua sessão.';
  }
}
desktop?.onOpen(openNotices);

let noticeRefresh = 0;
async function refreshNotices() {
  const current = ++noticeRefresh;
  try {
    const {items: alerts, unread} = await (await noticeRequest(inbox.dataset.alerts)).json();
    if (current !== noticeRefresh) return;
    document.querySelector('[data-unread]').textContent = String(unread);
    if (alerts.length && latest !== alerts[0].id) {
      latest = alerts[0].id;
      if (alerts[0].unread) {
        inbox.textContent = 'Novo aviso de limite. Abra Avisos das IAs para consultar.';
        await alertOnce(latest);
      }
    }
  } catch {
    inbox.textContent = 'Não foi possível atualizar os avisos.';
  }
}
for (const button of document.querySelectorAll('[data-reminder]')) {
  const { reminder: connection, model, cycle, reset: resetAt } = button.dataset;
  button.previousElementSibling.textContent = new Date(Number(resetAt)).toLocaleString('pt-BR');
  button.addEventListener('click', async () => {
    const requested = button.dataset.requested !== 'true';
    button.disabled = true;
    try {
      const response = await fetch('/api/limit-reminders', {
        method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(4000),
        body: new URLSearchParams({ connection, model, cycle, resetAt, enabled: String(requested) })
      });
      if (!response.ok) throw new Error();
      button.dataset.requested = String(requested);
      button.textContent = requested ? 'Cancelar lembrete' : 'Lembrar no horário estimado';
      inbox.textContent = requested ? 'Lembrete estimado agendado.' : 'Lembrete cancelado.';
    } catch {
      inbox.textContent = 'Não foi possível confirmar a alteração. Atualize a sala e confira a estimativa.';
    } finally {
      button.disabled = false;
    }
  });
}
for (const button of document.querySelectorAll('[data-read]')) {
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const response = await fetch('/api/limit-notices/read', {
        method: 'POST', body: new URLSearchParams({ id: button.dataset.read }), redirect: 'error', signal: AbortSignal.timeout(4000)
      });
      if (!response.ok) throw new Error();
      button.replaceWith('Lido');
      await refreshNotices();
    } catch {
      button.disabled = false;
      inbox.textContent = 'Não foi possível marcar o aviso.';
    }
  });
}
window.addEventListener('focus', refreshNotices);
setInterval(refreshNotices, 15000);

window.addEventListener('pagehide', () => {
  for (const field of document.querySelectorAll('textarea[name="prompt"]')) field.value = '';
  document.querySelector('[data-approvals]')?.replaceChildren();
});
