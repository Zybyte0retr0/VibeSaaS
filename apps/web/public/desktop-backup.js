// "Backups deste computador" (só no app). A página só pede; restaurar é confirmado numa janela do aplicativo.
{
  const panel = document.querySelector('[data-desktop-backup]');
  const desktop = window.talkbyteDesktop;
  if (panel) {
    const find = name => panel.querySelector(`[data-backup-${name}]`);
    const [warning, create, open, status, failure, list] = ['warning', 'create', 'open', 'status', 'error', 'list'].map(find);
    const reasons = { daily: 'diário', manual: 'feito por você', 'pre-migration': 'antes de atualizar', 'before-restore': 'banco de antes de uma restauração' };
    const when = value => new Date(value).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
    const size = bytes => (bytes / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' MB';
    let busy = false;
    const lock = value => {
      busy = value;
      for (const button of panel.querySelectorAll('button')) button.disabled = value;
    };
    const render = overview => {
      warning.hidden = !overview.failed && !overview.stale;
      warning.textContent = overview.failed ? 'O último backup falhou. Confira o espaço livre no disco.'
        : overview.stale ? 'Não há backup dos últimos 7 dias.' : '';
      status.textContent = overview.backups.length ? `${overview.backups.length} backup(s) guardado(s).` : 'Nenhum backup ainda.';
      list.replaceChildren(...overview.backups.map(item => {
        const row = document.createElement('li');
        const text = document.createElement('span');
        text.textContent = `${when(item.createdAt)} · ${size(item.size)} · ${reasons[item.reason] ?? item.reason}`;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'secondary';
        button.textContent = 'Restaurar';
        button.setAttribute('aria-label', `Restaurar o backup de ${when(item.createdAt)}`);
        button.addEventListener('click', () => void act(() => desktop.restoreBackup(item.id), 'Conferindo o backup…'));
        row.append(text, button);
        return row;
      }));
    };
    const act = async (request, waiting) => {
      if (busy) return;
      lock(true);
      failure.textContent = '';
      const before = status.textContent;
      if (waiting) status.textContent = waiting;
      try {
        const reply = await request();
        if (reply.overview) render(reply.overview);
        else status.textContent = before;
        failure.textContent = reply.error ?? '';
      } catch {
        status.textContent = before;
        failure.textContent = 'O aplicativo recusou o pedido. Reabra o TalkByte.';
      }
      lock(false);
    };
    if (!desktop?.backupStatus) {
      status.textContent = 'Disponível só dentro do aplicativo de computador.';
      create.hidden = open.hidden = true;
    } else {
      create.addEventListener('click', () => void act(() => desktop.createBackup(), 'Fazendo o backup…'));
      open.addEventListener('click', () => void act(() => desktop.openBackups()));
      void act(() => desktop.backupStatus());
    }
  }
}
