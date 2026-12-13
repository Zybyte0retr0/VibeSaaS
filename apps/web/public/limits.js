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
    const {items: alerts, unread} = await response.json();
    document.querySelector('[data-unread]').textContent = String(unread);
    if (alerts.length && latest !== alerts[0].id) {
      latest = alerts[0].id;
      if (alerts[0].unread) {
        inbox.textContent = 'Novo aviso de limite. Abra Avisos das IAs para consultar.';
        if (notify && Notification.permission === 'granted') new Notification('Há um novo aviso das IAs', { tag: latest });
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
      await refresh();
    } catch {
      button.disabled = false;
      inbox.textContent = 'Não foi possível marcar o aviso.';
    }
  });
}
window.addEventListener('focus', refresh);
setInterval(refresh, 15000);

window.addEventListener('pagehide', () => {
  for (const field of document.querySelectorAll('textarea[name="prompt"]')) field.value = '';
  document.querySelector('[data-approvals]')?.replaceChildren();
});
