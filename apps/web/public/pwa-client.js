const connectionStatus = document.querySelector('[data-connection-status]');

function showConnectionStatus() {
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
  connectionStatus.textContent = navigator.onLine ? '' : local
    ? 'Sem conexão externa. O servidor local continua disponível.'
    : 'Sem conexão. Reconecte para acessar dados ou enviar alterações.';
}

window.addEventListener('online', showConnectionStatus);
window.addEventListener('offline', showConnectionStatus);
showConnectionStatus();

if (window.isSecureContext && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/pwa-offline.js', { updateViaCache: 'none' }).catch(() => {
    // The web application remains usable if installation is unavailable.
  });
}
