{
  const root = document.querySelector('[data-chat-history]');
  const url = root.dataset.chatHistory;
  const form = root.querySelector('form');
  const erase = root.querySelector('[data-erase]');
  const list = root.querySelector('ol');
  const status = root.querySelector('[role="status"]');
  const active = new URL(location.href).searchParams.get('session');
  let revision = 0;
  let timer;
  let closed = false;

  function clear() {
    revision++;
    clearTimeout(timer);
    list.replaceChildren();
    form.hidden = erase.hidden = true;
  }

  async function update(body) {
    if (closed) return;
    clear();
    const current = revision;
    status.textContent = 'Atualizando histórico…';
    try {
      const options = {redirect:'error',cache:'no-store',signal:AbortSignal.timeout(6000)};
      if (body) {
        const saved = await fetch(url, {...options,method:'POST',body});
        if (!saved.ok) throw new Error();
        if (current !== revision) return;
        if (body.get('days') === 'off') {
          document.querySelector('[data-sent]')?.remove();
          document.querySelector('.agent-output')?.replaceChildren();
        }
      }
      const response = await fetch(url,options);
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (current !== revision) return;
      const days = data.retention_days;
      status.textContent = days ? 'Histórico ativado · '+days+' dias · até 50 mensagens recentes' : 'Histórico desligado';
      form.hidden = false;
      form.elements.days.value = String(days ?? 7);
      form.querySelector('button').textContent = days ? 'Alterar prazo' : 'Ativar histórico';
      erase.hidden = !days;
      for (const item of data.messages) {
        if (item.attempt_id === active && document.querySelector('[data-sent]')) continue;
        const li = document.createElement('li');
        const who = document.createElement('strong');
        who.textContent = item.role === 'user' ? 'Você' : 'IA';
        li.append(who, document.createTextNode(item.body));
        list.append(li);
      }
      if (days) timer = setTimeout(() => update(), 60000);
    } catch {
      if (revision === current) status.textContent = 'Histórico indisponível. Atualize a página para conferir.';
    }
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    void update(new URLSearchParams({days:form.elements.days.value}));
  });
  erase.addEventListener('click', () => {
    if (confirm('Desligar e apagar todas as mensagens salvas deste chat?')) {
      void update(new URLSearchParams({days:'off',confirm:'erase'}));
    }
  });
  window.addEventListener('pagehide', () => { closed = true; clear(); });
  void update();
}
