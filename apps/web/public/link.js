// Vínculo celular × computador: preenche o código vindo do link (no fragmento, que não vai ao servidor) e acompanha o "Permitir".
const input = document.querySelector('[data-link-code]');
const code = new URLSearchParams(location.hash.slice(1)).get('c');
if (code !== null) {
  history.replaceState(null, '', location.pathname);
  if (input && /^[0-9A-Z]{8}$/.test(code)) input.value = code.slice(0, 4) + '-' + code.slice(4);
}
const watch = document.querySelector('[data-watch]');
if (watch) {
  const seen = watch.dataset.seen.split(',').filter(Boolean);
  const phone = watch.dataset.watch === '/link/status';
  const timer = setInterval(async () => {
    if (document.hidden) return;
    const response = await fetch(watch.dataset.watch, { headers: { Accept: 'application/json' }, redirect: 'manual' }).catch(() => null);
    if (!response) return;
    // Sessão encerrada (pedido recusado, vencido ou aparelho revogado).
    if (response.status === 401) {
      clearInterval(timer);
      const { next } = await response.json().catch(() => ({}));
      location.assign(next === '/login?vinculo=vencido' ? next : '/login');
      return;
    }
    if (!response.ok) return;
    const { pending } = await response.json();
    // No computador, só um pedido novo recarrega (o código na tela não pode sumir à toa). No celular, qualquer mudança.
    const changed = pending.some(id => !seen.includes(id)) || (phone && seen.some(id => !pending.includes(id)));
    if (!changed) return;
    clearInterval(timer);
    if (location.pathname + location.hash === watch.dataset.next || location.pathname === watch.dataset.next) location.reload();
    else location.assign(watch.dataset.next);
  }, 3000);
}
