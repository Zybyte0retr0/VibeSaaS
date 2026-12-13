const inbox = document.querySelector('[data-alerts]');
const enable = document.querySelector('[data-notify]');
let notify = false;
if (enable) {
  enable.disabled = !('Notification' in window) || !window.isSecureContext;
  enable.addEventListener('click', async () => {
    notify = Notification.permission === 'granted' || await Notification.requestPermission() === 'granted';
    enable.textContent = notify ? 'Notificações ativas nesta página' : 'Notificações bloqueadas pelo navegador';
    enable.disabled = true;
  });
}
let latest = inbox.dataset.latest;
async function refresh() {
  try {
    const response = await fetch(inbox.dataset.alerts, { redirect: 'error', signal: AbortSignal.timeout(4000) });
    if (response.status === 401 || response.status === 404) return;
    if (!response.ok) throw new Error();
    const alerts = await response.json();
    document.querySelector('[data-unread]').textContent = String(alerts.filter(item => item.unread).length);
    if (alerts.length && latest !== alerts[0].id) {
      latest = alerts[0].id;
      if (alerts[0].unread) {
        inbox.textContent = 'Novo aviso de limite. Abra Avisos de limites para consultar.';
        if (notify && Notification.permission === 'granted') new Notification('TalkByte · Limite restabelecido', { tag: latest });
      }
    }
  } catch {
    inbox.textContent = 'Não foi possível atualizar os avisos.';
  }
  setTimeout(refresh, 15000);
}
setTimeout(refresh, 15000);

window.addEventListener('pagehide', () => {
  for (const field of document.querySelectorAll('textarea[name="prompt"]')) field.value = '';
  document.querySelector('[data-approvals]')?.replaceChildren();
});
