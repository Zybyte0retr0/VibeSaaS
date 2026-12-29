// Fotos de perfil. A imagem vai por cima da inicial e é sempre a versão parada; só a janela da ligação usa data-animated.
'use strict';
(() => {
  // Foto nova em mensagem que chegou ao vivo: mesmo HTML que o servidor manda.
  window.talkbytePhoto = (avatar, account, photo) => {
    if (!photo || !account) return;
    const image = document.createElement('img');
    const address = '/avatars/' + encodeURIComponent(account);
    image.alt = '';
    image.width = image.height = 40;
    image.loading = 'lazy';
    if (photo.animated) image.dataset.animated = address + '/animated?v=' + encodeURIComponent(photo.v);
    image.src = address + '?v=' + encodeURIComponent(photo.v);
    avatar.append(image);
  };
  // Se a imagem falhar (removida, sem acesso ou sem rede), volta a inicial. A ligação (data-still) cuida das suas.
  document.addEventListener('error', event => {
    const image = event.target;
    if (image instanceof HTMLImageElement && image.parentElement?.classList.contains('avatar') && !image.dataset.still) image.remove();
  }, true);
  for (const image of document.querySelectorAll('.avatar > img')) if (image.complete && !image.naturalWidth) image.remove();

  // Prévia antes de salvar: um quadro parado desenhado num canvas (a política de conteúdo não permite imagem blob: ou data:).
  const input = document.querySelector('[data-photo-input]');
  const canvas = document.querySelector('[data-photo-preview]');
  if (!input || !canvas || !window.createImageBitmap) return;
  const status = document.querySelector('[data-photo-status]');
  let chosen = 0;
  input.addEventListener('change', async () => {
    const current = ++chosen;
    const file = input.files?.[0];
    canvas.hidden = true;
    status.textContent = '';
    if (!file) return;
    if (file.size > 1024 * 1024) { status.textContent = 'A foto deve ter até 1 MB.'; return; }
    try {
      const bitmap = await createImageBitmap(file);
      if (current !== chosen) return;
      const side = Math.min(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d');
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      canvas.hidden = false;
      status.textContent = 'Prévia. Toque em Salvar foto para usar.';
    } catch { status.textContent = 'Não foi possível mostrar a prévia deste arquivo.'; }
  });
})();
