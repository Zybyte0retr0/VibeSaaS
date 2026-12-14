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
