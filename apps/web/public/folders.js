{
const button = document.querySelector('[data-pick-folder]');
const status = document.querySelector('[data-folder-status]');
const api = window.talkbyte?.folders;
if (button && status && api && typeof api.pick === 'function') {
  button.hidden = false;
  button.addEventListener('click', async () => {
    button.disabled = true;
    status.textContent = '';
    let result;
    try { result = await api.pick(); } catch { result = { error: 'Não foi possível adicionar a pasta.' }; }
    if (result && result.cancelled) { button.disabled = false; return; }
    if (result && result.folder) {
      status.textContent = 'Pasta adicionada. Reinicie o gateway do Bridge para usá-la.';
      setTimeout(() => location.reload(), 3000);
      return;
    }
    status.textContent = result && typeof result.error === 'string' && result.error ? result.error : 'Não foi possível adicionar a pasta.';
    button.disabled = false;
  });
}
}
