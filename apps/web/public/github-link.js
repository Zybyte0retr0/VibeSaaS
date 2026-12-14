// Enquanto o código do GitHub está pendente, consulta o estado do vínculo e recarrega a página quando mudar.
(() => {
  const waiting = document.querySelector('[data-github-poll]');
  if (!waiting) return;
  const timer = setInterval(async () => {
    try {
      const response = await fetch('/settings/github/status', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (!response.ok) return;
      const { state } = await response.json();
      if (state !== 'pending') { clearInterval(timer); location.reload(); }
    } catch {
      // Sem rede por um instante: tenta de novo no próximo ciclo.
    }
  }, 3000);
})();
