{
function readLinkCode() {
  const fragment = location.hash.slice(1);
  if (fragment) history.replaceState(null, '', location.pathname + location.search);
  const redeem = document.querySelector('#redeem');
  if (redeem && /^[A-F0-9]{24}$/.test(fragment)) {
    redeem.open = true;
    redeem.querySelector('[name=code]').value = fragment;
    redeem.querySelector('[name=label]').focus();
}
}
window.addEventListener('hashchange', readLinkCode);
readLinkCode();
const panel = document.querySelector('[data-code-expiry]');
if (panel) {
  const tick = () => {
    const left = Math.ceil((Number(panel.dataset.codeExpiry) - Date.now()) / 1000);
    if (left <= 0) panel.textContent = 'Código expirado. Gere outro em Dispositivos.';
    else {
      panel.querySelector('time').textContent = 'Expira em ' + left + ' s';
      setTimeout(tick, 1000);
    }
  };
  tick();
  window.addEventListener('pagehide', () => panel.replaceChildren());
}
function offline() {
  for (const button of document.querySelectorAll('.mobile button')) button.disabled = !navigator.onLine;
}
window.addEventListener('offline', offline);
window.addEventListener('online', offline);
document.addEventListener('submit', event => { if (!navigator.onLine) event.preventDefault(); });
offline();
}

window.addEventListener('pagehide', () => {
  for (const field of document.querySelectorAll('textarea[name="prompt"]')) field.value = '';
  document.querySelector('[data-approvals]')?.replaceChildren();
});
