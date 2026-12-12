const connectionStatus = document.querySelector('[data-connection-status]');

function showConnectionStatus() {
  connectionStatus.textContent = navigator.onLine ? '' : 'Sem conexão. Reconecte para acessar dados ou enviar alterações.';
}

window.addEventListener('online', showConnectionStatus);
window.addEventListener('offline', showConnectionStatus);
showConnectionStatus();

if (window.isSecureContext && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/pwa-offline.js', { updateViaCache: 'none' }).catch(() => {
    // The web application remains usable if installation is unavailable.
  });
}
