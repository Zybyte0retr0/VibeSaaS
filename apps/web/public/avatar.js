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

  // Antes de salvar: foto parada grande (celular) é reduzida aqui mesmo, e a prévia é um quadro desenhado num canvas
  // (a política de conteúdo não permite imagem blob: ou data:). O servidor confere tudo de novo.
  const input = document.querySelector('[data-photo-input]');
  const canvas = document.querySelector('[data-photo-preview]');
  if (!input || !canvas || !window.createImageBitmap) return;
  const status = document.querySelector('[data-photo-status]');
  const megabyte = 1024 * 1024;
  const onlyGif = 'Só GIF pode ser animado. Envie um GIF, ou uma imagem parada em PNG, JPEG ou WebP.';
  let chosen = 0;
  let pending; // ajuste em andamento: segura o envio

  const kind = bytes => {
    const text = (from, to) => String.fromCharCode(...bytes.subarray(from, to));
    if (text(0, 4) === 'GIF8') return { gif: true };
    if (text(1, 4) === 'PNG') {
      // APNG: o bloco acTL vem antes dos pixels.
      const view = new DataView(bytes.buffer);
      for (let at = 8; at + 8 <= bytes.length; at += 12 + view.getUint32(at)) {
        const type = text(at + 4, at + 8);
        if (type === 'acTL') return { animated: true, type: 'image/png' };
        if (type === 'IDAT') break;
      }
      return { type: 'image/png' };
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return { type: 'image/jpeg' };
    if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') {
      return { type: 'image/webp', animated: text(12, 16) === 'VP8X' && (bytes[20] & 2) !== 0 };
    }
    return {}; // desconhecido: o servidor responde
  };

  // Desenha com o lado maior em no máximo `side` e devolve um arquivo que cabe no limite de foto parada.
  async function shrink(bitmap, type) {
    for (const side of [1024, 768, 512]) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const work = document.createElement('canvas');
      work.width = Math.max(1, Math.round(bitmap.width * scale));
      work.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = work.getContext('2d');
      context.drawImage(bitmap, 0, 0, work.width, work.height);
      let clear = false;
      if (type !== 'image/jpeg') {
        const { data } = context.getImageData(0, 0, work.width, work.height);
        for (let at = 3; at < data.length && !clear; at += 4) clear = data[at] < 255;
      }
      // Sem transparência: JPEG. Com transparência: WebP (ou PNG, se o navegador não gravar WebP).
      const blob = await new Promise(done => work.toBlob(done, clear ? 'image/webp' : 'image/jpeg', 0.85));
      if (blob && blob.size <= megabyte) return { blob, width: work.width, height: work.height };
    }
    throw new Error('grande demais');
  }

  async function prepare(file, current) {
    const stale = () => current !== chosen;
    const refuse = message => { input.value = ''; status.textContent = message; };
    if (file.size > 25 * megabyte) return refuse('Arquivo grande demais. Escolha uma imagem de até 25 MB.');
    try {
      const info = kind(new Uint8Array(await file.arrayBuffer()));
      if (stale()) return;
      if (info.gif && file.size > 3 * megabyte) return refuse('O GIF deve ter até 3 MB.');
      if (info.animated) return refuse(onlyGif);
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      if (stale()) return bitmap.close();
      const side = Math.min(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d');
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
      let note = 'Prévia. Toque em Salvar foto para usar.';
      if (info.type && (file.size > megabyte || Math.max(bitmap.width, bitmap.height) > 2048)) {
        const small = await shrink(bitmap, info.type);
        if (stale()) return bitmap.close();
        const list = new DataTransfer();
        const extension = small.blob.type.split('/')[1];
        list.items.add(new File([small.blob], 'foto.' + extension, { type: small.blob.type }));
        input.files = list.files;
        note = `Foto ajustada para envio (${small.width} × ${small.height}). Toque em Salvar foto para usar.`;
      }
      bitmap.close();
      canvas.hidden = false;
      status.textContent = note;
    } catch {
      if (!stale()) status.textContent = 'Não foi possível preparar este arquivo. Escolha outra imagem.';
    }
  }

  input.addEventListener('change', () => {
    const current = ++chosen;
    const file = input.files?.[0];
    canvas.hidden = true;
    pending = undefined;
    status.textContent = file ? 'Preparando a foto…' : '';
    if (!file) return;
    const task = prepare(file, current).finally(() => { if (current === chosen) pending = undefined; });
    pending = task;
  });
  input.form.addEventListener('submit', event => {
    if (!pending) return;
    event.preventDefault();
    const { submitter } = event;
    const current = chosen;
    // Recusado durante o ajuste: o campo fica vazio e a mensagem já está na tela.
    void pending.then(() => { if (current === chosen && input.files.length) input.form.requestSubmit(submitter); });
  });
})();
