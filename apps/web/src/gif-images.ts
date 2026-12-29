// GIF da foto de perfil. Sem dependência: o arquivo é reconstruído bloco a bloco só com o que desenha (descritor lógico, tabelas de
// cor, controle gráfico e imagens). Comentários, XMP, texto, blocos desconhecidos e tudo depois do fim são descartados. O fluxo LZW é
// percorrido contando pixels, sem descompactar na memória, e precisa dar exatamente o tamanho de cada quadro.
import { InvalidImage } from './feed-images.ts';

export const maxGifSide = 1024;
export const maxGifFrames = 300;
// Soma da área de todos os quadros: limita o trabalho de desenhar (um arquivo pequeno pode anunciar muitos pixels).
export const maxGifPixels = 40_000_000;
// Centésimos de segundo. Os navegadores só trocam atrasos de 0 e 1 por 10; de 2 em diante respeitam. A mesma regra vale aqui.
export const minGifDelay = 2;
const defaultGifDelay = 10;

export type CleanGif = { width: number; height: number; animated: boolean; data: Buffer; still: Buffer };

const broken = () => new InvalidImage('GIF inválido ou corrompido.');
const tooBig = () => new InvalidImage(`GIF grande demais. Use até ${maxGifSide} pixels por lado, ${maxGifFrames} quadros e animações curtas.`, 413);

type Frame = { disposal: number; transparent: number | null; delay: number; descriptor: Buffer; table: Buffer; minCode: number; data: Buffer };

// Devolve quantos bytes do fluxo foram realmente usados.
function checkLzw(data: Buffer, minCode: number, pixels: number) {
  const clear = 1 << minCode, end = clear + 1;
  const length = new Uint32Array(4096).fill(1, 0, clear);
  let size = minCode + 1, next = end + 1, previous = -1, total = 0, bits = 0, held = 0, offset = 0;
  for (;;) {
    while (held < size && offset < data.length) { bits |= data[offset++] << held; held += 8; }
    if (held < size) break;
    const code = bits & ((1 << size) - 1);
    bits >>>= size;
    held -= size;
    if (code === clear) { size = minCode + 1; next = end + 1; previous = -1; continue; }
    if (code === end) break;
    if (previous < 0) {
      if (code >= clear) throw broken();
      total += 1;
    } else {
      if (code > next) throw broken();
      const added = length[previous] + 1;
      total += code < next ? length[code] : added;
      if (next < 4096) {
        length[next++] = added;
        if (next === 1 << size && size < 12) size++;
      }
    }
    previous = code;
    if (total > pixels) throw broken();
  }
  if (total !== pixels) throw broken();
  return offset - (held >> 3);
}

function parse(input: Buffer) {
  let offset = 0;
  const take = (length: number) => {
    if (offset + length > input.length) throw broken();
    return input.subarray(offset, offset += length);
  };
  const byte = () => take(1)[0];
  // Percorre os sub-blocos sem criar um objeto por bloco: um arquivo com blocos de 1 byte teria mais de um milhão deles.
  const skip = () => {
    let total = 0;
    for (let length = byte(); length; length = byte()) {
      if (offset + length > input.length) throw broken();
      offset += length;
      total += length;
    }
    return total;
  };
  const blocks = () => {
    const start = offset, out = Buffer.allocUnsafe(skip());
    for (let from = start, to = 0; input[from]; from += input[from] + 1) {
      if (input[from] === 1) out[to++] = input[from + 1];
      else to += input.copy(out, to, from + 1, from + 1 + input[from]);
    }
    return out;
  };
  const table = (packed: number) => packed & 0x80 ? take(3 * (2 << (packed & 7))) : Buffer.alloc(0);

  const signature = take(6).toString('latin1');
  if (signature !== 'GIF87a' && signature !== 'GIF89a') throw broken();
  const screen = Buffer.from(take(7));
  screen[6] = 0; // Proporção de pixel: os navegadores ignoram.
  const width = screen.readUInt16LE(0), height = screen.readUInt16LE(2);
  if (!width || !height) throw broken();
  if (width > maxGifSide || height > maxGifSide) throw tooBig();
  const global = table(screen[4]);
  const frames: Frame[] = [];
  let control = { disposal: 0, transparent: null as number | null, delay: 0 };
  let area = 0;
  for (;;) {
    const kind = byte();
    if (kind === 0x3b) break;
    if (kind === 0x21) {
      const label = byte();
      if (label === 0xf9) {
        const single = input[offset] === 4 && input[offset + 5] === 0;
        const body = blocks();
        if (!single) throw broken();
        const disposal = (body[0] >> 2) & 7;
        control = { disposal: disposal > 3 ? 0 : disposal, transparent: body[0] & 1 ? body[3] : null, delay: body.readUInt16LE(1) };
      } else {
        skip();
        if (label === 0x01) control = { disposal: 0, transparent: null, delay: 0 }; // Texto desenhado: descartado.
      }
      continue;
    }
    if (kind !== 0x2c) throw broken();
    const descriptor = take(9);
    const [left, top, w, h] = [0, 2, 4, 6].map(at => descriptor.readUInt16LE(at));
    if (!w || !h || left + w > width || top + h > height) throw broken();
    area += w * h;
    if (frames.length >= maxGifFrames || area > maxGifPixels) throw tooBig();
    const local = table(descriptor[8]);
    if (!local.length && !global.length) throw broken();
    const minCode = byte();
    if (minCode < 2 || minCode > 8) throw broken();
    const data = blocks();
    const used = checkLzw(data, minCode, w * h);
    const clean = Buffer.from(descriptor);
    clean[8] &= local.length ? 0xc7 : 0x40; // Fica só: tabela local, entrelaçamento e o tamanho da tabela.
    frames.push({ ...control, descriptor: clean, table: local, minCode, data: data.subarray(0, used) });
    control = { disposal: 0, transparent: null, delay: 0 };
  }
  if (!frames.length) throw broken();
  screen[4] &= global.length ? 0xf7 : 0x70;
  return { width, height, screen, global, frames };
}

// Repetição sempre contínua: quem decide quando a foto se mexe é a ligação, não o arquivo.
const loop = Buffer.concat([Buffer.from([0x21, 0xff, 0x0b]), Buffer.from('NETSCAPE2.0', 'latin1'), Buffer.from([0x03, 0x01, 0x00, 0x00, 0x00])]);

function build(screen: Buffer, global: Buffer, frames: Frame[]) {
  const animated = frames.length > 1;
  const out: Buffer[] = [Buffer.from('GIF89a', 'latin1'), screen, global];
  if (animated) out.push(loop);
  for (const frame of frames) {
    const control = Buffer.from([0x21, 0xf9, 0x04, (frame.disposal << 2) | (frame.transparent === null ? 0 : 1), 0, 0, frame.transparent ?? 0, 0]);
    control.writeUInt16LE(animated ? frame.delay < minGifDelay ? defaultGifDelay : frame.delay : 0, 4);
    out.push(control, Buffer.from([0x2c]), frame.descriptor, frame.table, Buffer.from([frame.minCode]));
    for (let at = 0; at < frame.data.length; at += 255) {
      const part = frame.data.subarray(at, at + 255);
      out.push(Buffer.from([part.length]), part);
    }
    out.push(Buffer.from([0]));
  }
  out.push(Buffer.from([0x3b]));
  return Buffer.concat(out);
}

export function sanitizeGif(input: Buffer): CleanGif {
  const { width, height, screen, global, frames } = parse(input);
  const still = build(screen, global, frames.slice(0, 1));
  return { width, height, animated: frames.length > 1, data: frames.length > 1 ? build(screen, global, frames) : still, still };
}
