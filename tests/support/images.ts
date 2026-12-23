// Imagens sintéticas para os testes do Feed: estruturas válidas geradas em memória, sem arquivo nem dado real.
import { crc32, deflateSync } from 'node:zlib';

export const pngChunk = (type: string, body: Buffer) => {
  const out = Buffer.alloc(body.length + 12);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'latin1');
  body.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, body.length + 8)), body.length + 8);
  return out;
};

export function png(width = 2, height = 2, extra: Buffer[] = [], trailer = Buffer.alloc(0)) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  // Linhas com filtro 0; dimensões gigantes só existem no cabeçalho (não geram os pixels).
  const pixels = deflateSync(Buffer.alloc(width * height > 1_000_000 ? 8 : height * (1 + width * 3), 0));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', header), ...extra,
    pngChunk('IDAT', pixels), pngChunk('IEND', Buffer.alloc(0)), trailer]);
}

const segment = (marker: number, body: Buffer) => {
  const out = Buffer.alloc(body.length + 4);
  out.set([0xff, marker], 0);
  out.writeUInt16BE(body.length + 2, 2);
  body.copy(out, 4);
  return out;
};

export function jpeg(extra: Buffer[] = [], trailer = Buffer.alloc(0)) {
  const frame = Buffer.from([8, 0, 4, 0, 6, 1, 1, 0x11, 0]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...extra, segment(0xdb, Buffer.alloc(65, 1)), segment(0xc0, frame), segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]), Buffer.from([0xff, 0xd9]), trailer]);
}
export const app1 = (text: string) => segment(0xe1, Buffer.from(`Exif\0\0${text}`));
export const comment = (text: string) => segment(0xfe, Buffer.from(text));

const riffChunk = (type: string, body: Buffer) => {
  const out = Buffer.alloc(8 + body.length + (body.length & 1));
  out.write(type, 0, 'latin1');
  out.writeUInt32LE(body.length, 4);
  body.copy(out, 8);
  return out;
};

export function webp(options: { metadata?: string; animated?: boolean } = {}) {
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x0c | (options.animated ? 0x02 : 0);
  // Largura e altura menos um: o mesmo 2 x 2 do quadro VP8L.
  vp8x.writeUIntLE(1, 4, 3);
  vp8x.writeUIntLE(1, 7, 3);
  const lossless = Buffer.from([0x2f, 0x01, 0x40, 0x00, 0x00, 0x00]);
  const chunks = [riffChunk('VP8X', vp8x), riffChunk('VP8L', lossless),
    ...(options.metadata ? [riffChunk('EXIF', Buffer.from(options.metadata)), riffChunk('XMP ', Buffer.from(options.metadata))] : [])];
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}
