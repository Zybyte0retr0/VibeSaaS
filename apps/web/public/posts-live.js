// Feed: aviso de novidades ao vivo. Só nós de texto; o conteúdo novo vem de uma recarga pedida pela pessoa.
(() => {
  const root = document.querySelector('[data-feed-live]');
  if (!root || !window.LiveSource) return;
  const post = root.dataset.post ?? '';
  const notice = root.querySelector('.feed-fresh');
  const link = notice?.querySelector('a');
  const query = new URLSearchParams({ after: root.dataset.after ?? '0' });
  if (post) query.set('post', post);
  // Canal do fluxo único (mux.js), que também solta e reabre ao sair e voltar para a página.
  const source = new LiveSource('/posts/events?' + query);
  const show = text => {
    if (!notice || !link) return;
    link.textContent = text;
    notice.hidden = false;
  };
  let seen;
  source.addEventListener('fresh', event => {
    const count = Number(JSON.parse(event.data).count);
    if (count > 0) show(`${count >= 100 ? '99+' : count} ${count === 1 ? 'publicação nova' : 'publicações novas'}. Atualizar`);
  });
  source.addEventListener('post', event => {
    const data = JSON.parse(event.data);
    const card = root.querySelector('.post-card');
    const likes = card?.querySelector('[data-count="likes"]');
    const comments = card?.querySelector('[data-count="comments"]');
    if (likes) likes.textContent = String(Number(data.likes));
    if (comments) comments.textContent = String(Number(data.comments));
    for (const item of card?.querySelectorAll('[data-reaction]') ?? []) {
      const total = Number(data.reactions?.[item.dataset.reaction] ?? 0);
      const count = item.querySelector('.count');
      if (count) count.textContent = String(total);
    }
    // Compara com o primeiro estado recebido: comentário novo, editado ou apagado, ou publicação editada.
    const key = `${data.comments}|${data.stamp}`;
    if (seen === undefined) seen = key;
    else if (seen !== key) show('Há novidades nesta publicação. Atualizar');
  });
  source.addEventListener('gone', () => { source.close(); show('Esta publicação não está mais disponível. Atualizar'); });
  source.addEventListener('revoked', () => source.close());
})();
