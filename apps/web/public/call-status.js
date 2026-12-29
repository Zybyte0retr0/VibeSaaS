// Telas de conversa: quem está na ligação (ao vivo), o botão do cabeçalho e o aviso de chamada recebida (sem som).
{
  const box = document.querySelector('[data-call-watch]');
  if (box && window.LiveSource) {
    const button = document.querySelector('[data-call-open]');
    const names = box.querySelector('[data-call-people]');
    const ringing = box.querySelector('[data-call-ringing]');
    const workspaceQuery = item => `?workspace=${encodeURIComponent(item.workspace)}&conversation=${encodeURIComponent(item.conversation)}`;

    // Se a janela da ligação já está aberta nesta sala, só traz para a frente: recarregar derrubaria a ligação.
    const reuse = event => {
      const link = event.currentTarget;
      if (!link.dataset.mine) return;
      const current = window.open('', 'talkbyte-call');
      if (!current) return;
      event.preventDefault();
      let same = false;
      try { same = current.location.href === link.href; } catch { /* outra origem */ }
      if (!same) current.location.href = link.href;
      current.focus();
    };
    button?.addEventListener('click', reuse);

    const shown = new Map();
    const ring = list => {
      const wanted = new Set(list.map(item => item.conversation));
      for (const [id, element] of shown) if (!wanted.has(id)) { element.remove(); shown.delete(id); }
      for (const item of list) {
        if (shown.has(item.conversation)) continue;
        const element = document.createElement('div');
        element.className = 'call-incoming';
        element.setAttribute('role', 'alert');
        const text = document.createElement('p');
        text.textContent = `${item.from} está ligando para você.`;
        const enter = document.createElement('a');
        enter.className = 'call-button';
        enter.textContent = 'Entrar';
        enter.href = '/call/room' + workspaceQuery(item);
        enter.target = 'talkbyte-call';
        const refuse = document.createElement('button');
        refuse.type = 'button';
        refuse.className = 'secondary';
        refuse.textContent = 'Recusar';
        refuse.addEventListener('click', async () => {
          refuse.disabled = true;
          const response = await fetch('/call/decline?workspace=' + encodeURIComponent(item.workspace), {
            method: 'POST', body: new URLSearchParams({ conversation: item.conversation })
          }).catch(() => undefined);
          if (!response?.ok) refuse.disabled = false;
        });
        element.append(text, enter, refuse);
        ringing.append(element);
        shown.set(item.conversation, element);
      }
    };

    const stream = new LiveSource(box.dataset.callWatch);
    stream.addEventListener('state', event => {
      const { room, ringing: list } = JSON.parse(event.data);
      if (room && button) {
        const label = button.querySelector('.label');
        label.textContent = room.mine ? 'Na ligação' : room.count ? `Entrar na ligação (${room.count})` : 'Ligar';
        button.setAttribute('aria-label', label.textContent);
        button.title = label.textContent;
        button.classList.toggle('live', room.count > 0);
        if (room.mine) button.dataset.mine = '1';
        else delete button.dataset.mine;
      }
      names.textContent = room?.count ? 'Na ligação: ' + room.people.join(', ') : '';
      names.hidden = !room?.count;
      ring(list);
      box.hidden = !room?.count && !list.length;
    });
  }
}
