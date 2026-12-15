// "Só neste aparelho": controls for appearance.js. Nothing here is sent to the server.
{
  const api = window.talkbyteAppearance;
  const section = document.querySelector('[data-device-appearance]');
  if (api && section) {
    section.hidden = false;
    const status = section.querySelector('[role="status"]');
    const fields = {
      theme: section.querySelector('[name="device-theme"]'),
      size: section.querySelector('[name="device-size"]'),
      density: section.querySelector('[name="device-density"]'),
      motion: section.querySelector('[name="device-motion"]')
    };
    const show = () => {
      const saved = api.read();
      for (const [name, field] of Object.entries(fields)) field.value = saved[name] ?? (name === 'theme' ? 'account' : api.options[name][0]);
    };
    const say = text => { status.textContent = text; };
    for (const [name, field] of Object.entries(fields)) {
      field.addEventListener('change', () => {
        const value = field.value;
        const valid = name === 'theme' ? value === 'account' || api.themes.includes(value) : api.options[name].includes(value);
        if (!valid) return;
        api.write({ [name]: name === 'theme' && value === 'account' ? undefined : value });
        say('Preferência salva só neste aparelho.');
      });
    }
    section.querySelector('[data-follow-account]').addEventListener('click', () => {
      api.clear();
      show();
      say('Este aparelho voltou a seguir a conta.');
    });
    show();
  }
}

// Copiar a chave TOTP (só na tela de ativação): usa a área de transferência do navegador; sem ela, seleciona o texto.
for (const button of document.querySelectorAll('[data-copy-target]')) {
  button.addEventListener('click', async () => {
    const target = document.getElementById(button.dataset.copyTarget);
    if (!target) return;
    const text = target.textContent.replace(/\s/g, '');
    try { await navigator.clipboard.writeText(text); button.textContent = 'Chave copiada'; }
    catch { getSelection().selectAllChildren(target); button.textContent = 'Selecionada, copie com Ctrl+C'; }
  });
}
