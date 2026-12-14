{
const button = document.querySelector('[data-pick-folder]');
const status = document.querySelector('[data-folder-status]');
const api = window.talkbyte?.folders;
if (button && status && api && typeof api.pick === 'function') {
  button.hidden = false;
  button.addEventListener('click', async () => {
    button.disabled = true;
    status.textContent = '';
    try {
      const result = await api.pick();
      if (result && result.canceled) { button.disabled = false; return; }
      status.textContent = 'Pasta adicionada. O Bridge envia a lista em instantes.';
      setTimeout(() => location.reload(), 3000);
    } catch (error) {
      status.textContent = error instanceof Error && error.message ? error.message : 'Não foi possível adicionar a pasta.';
      button.disabled = false;
    }
  });
}
}
