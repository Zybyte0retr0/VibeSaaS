// Prints do Feed. Sem dependência: a imagem é reconstruída bloco a bloco só com o que é necessário para desenhar.
// O formato é decidido pela assinatura dos bytes (o MIME e o nome enviados são ignorados). EXIF, GPS, XMP, comentários, perfis de cor e
// tudo que vier depois do fim da imagem são descartados. Os arquivos ficam em <dados>/feed-images, com o uuid como nome.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { crc32, inflateSync } from 'node:zlib';
import { purgeFromBackups } from './backup.ts';
import type { Database } from './database.ts';

export const maxImageBytes = 5 * 1024 * 1024;
// Teto para print de tela (5K tem 14,7 megapixels; captura longa de página cabe com folga).
const maxSide = 10_000;
const maxPixels = 20_000_000;
// Teto do PNG descompactado, conferido em memória (20 megapixels em RGBA de 8 bits).
const maxRawBytes = 81_000_000;

export class InvalidImage extends Error {
  status: number;
  constructor(message: string, status = 415) { super(message); this.status = status; }
}
export type CleanImage = { mime: 'image/png' | 'image/jpeg' | 'image/webp'; width: number; height: number; data: Buffer };

const broken = () => new InvalidImage('Arquivo de imagem inválido ou corrompido. Envie um PNG, JPEG ou WebP.');

export class AnimatedImage extends InvalidImage {
  constructor() { super('Imagem animada não é aceita. Envie um print parado.'); }
}
const animated = () => new AnimatedImage();

function sized(width: number, height: number) {
  if (width < 1 || height < 1) throw broken();
  if (width > maxSide || height > maxSide || width * height > maxPixels) {
    throw new InvalidImage(`Imagem grande demais. Use até ${maxSide} pixels por lado e ${maxPixels / 1_000_000} megapixels.`, 413);
  }
}

const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const pngKeep = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'sBIT', 'bKGD', 'pHYs']);

// Tamanho que os pixels descompactados precisam ter para as dimensões do cabeçalho (inclui o entrelaçamento Adam7).
function pngRawBytes(header: Buffer) {
  const width = header.readUInt32BE(0), height = header.readUInt32BE(4);
  const [depth, color, compression, filter, interlace] = header.subarray(8, 13);
  const depths: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
  if (!depths[color]?.includes(depth) || compression || filter || interlace > 1) throw broken();
  const bits = depth * [1, 0, 3, 1, 2, 0, 4][color];
  const passes = interlace ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  return passes.reduce((total, [x, y, stepX, stepY]) => {
    const w = Math.ceil((width - x) / stepX), h = Math.ceil((height - y) / stepY);
    return w > 0 && h > 0 ? total + h * (1 + Math.ceil(w * bits / 8)) : total;
  }, 0);
}

// Os blocos IDAT precisam formar um único fluxo zlib com exatamente os pixels anunciados, sem sobra escondida.
function checkPixels(chunks: Buffer[], expected: number) {
  if (expected > maxRawBytes) throw new InvalidImage('Imagem grande demais. Salve o print em 8 bits por cor ou reduza o tamanho.', 413);
  const packed = Buffer.concat(chunks);
  let raw: Buffer, used: number;
  try {
    const result = inflateSync(packed, { maxOutputLength: expected, info: true }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    raw = result.buffer;
    used = result.engine.bytesWritten;
  } catch { throw broken(); }
  if (raw.length !== expected || used !== packed.length) throw broken();
}

function png(input: Buffer): CleanImage {
  const out: Buffer[] = [pngSignature];
  const pixels: Buffer[] = [];
  let offset = 8, width = 0, height = 0, expected = 0;
  for (;;) {
    if (offset + 12 > input.length) throw broken();
    const length = input.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > input.length) throw broken();
    const type = input.toString('latin1', offset + 4, offset + 8);
    if (!/^[A-Za-z]{4}$/.test(type) || input.readUInt32BE(end - 4) !== crc32(input.subarray(offset + 4, end - 4))) throw broken();
    if (offset === 8) {
      if (type !== 'IHDR' || length !== 13) throw broken();
      width = input.readUInt32BE(offset + 8);
      height = input.readUInt32BE(offset + 12);
      sized(width, height);
      expected = pngRawBytes(input.subarray(offset + 8, offset + 21));
    } else if (type === 'IHDR') throw broken();
    if (type === 'acTL' || type === 'fcTL' || type === 'fdAT') throw animated();
    // Bloco crítico desconhecido (inicial maiúscula) muda o significado da imagem: recusado em vez de descartado.
    if (!pngKeep.has(type) && type[0] === type[0].toUpperCase()) throw broken();
    if (pngKeep.has(type)) out.push(input.subarray(offset, end));
    if (type === 'IDAT') pixels.push(input.subarray(offset + 8, end - 4));
    offset = end;
    if (type === 'IEND') break;
  }
  if (!pixels.length) throw broken();
  checkPixels(pixels, expected);
  return { mime: 'image/png', width, height, data: Buffer.concat(out) };
}

function jpeg(input: Buffer): CleanImage {
  const out: Buffer[] = [input.subarray(0, 2)];
  let offset = 2, width = 0, height = 0, scanned = false;
  for (;;) {
    if (offset + 2 > input.length || input[offset] !== 0xff) throw broken();
    while (input[offset + 1] === 0xff) offset++;
    const marker = input[offset + 1];
    if (marker === 0xd9) { out.push(Buffer.from([0xff, 0xd9])); break; }
    if (marker === undefined || marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd8) || offset + 4 > input.length) throw broken();
    const length = input.readUInt16BE(offset + 2);
    let end = offset + 2 + length;
    if (length < 2 || end > input.length) throw broken();
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (width || length < 8) throw broken();
      height = input.readUInt16BE(offset + 5);
      width = input.readUInt16BE(offset + 7);
      sized(width, height);
    }
    // APP14 da Adobe diz como as cores foram codificadas: só os 12 bytes padrão ficam. Todo outro APPn e os comentários saem.
    const adobe = marker === 0xee && length === 14 && input.toString('latin1', offset + 4, offset + 9) === 'Adobe';
    const metadata = (marker >= 0xe0 && marker <= 0xef) || marker >= 0xf0;
    if (marker === 0xda) {
      if (!width) throw broken();
      // Dados comprimidos vão até o próximo marcador que não seja byte escapado, reinício ou preenchimento.
      while (end + 1 < input.length && !(input[end] === 0xff && input[end + 1] !== 0x00 && input[end + 1] !== 0xff && !(input[end + 1] >= 0xd0 && input[end + 1] <= 0xd7))) end++;
      if (end + 1 >= input.length) throw broken();
      scanned = true;
    }
    if (!metadata || adobe) out.push(input.subarray(offset, end));
    offset = end;
  }
  if (!width || !scanned) throw broken();
  return { mime: 'image/jpeg', width, height, data: Buffer.concat(out) };
}

function webp(input: Buffer): CleanImage {
  const total = input.readUInt32LE(4) + 8;
  if (total > input.length || total < 20) throw broken();
  const chunks: Buffer[] = [];
  let offset = 12, width = 0, height = 0, frames = 0;
  while (offset + 8 <= total) {
    const type = input.toString('latin1', offset, offset + 4);
    const length = input.readUInt32LE(offset + 4);
    const end = offset + 8 + length + (length & 1);
    if (end > total) throw broken();
    const body = input.subarray(offset + 8, offset + 8 + length);
    if (type === 'ANIM' || type === 'ANMF') throw animated();
    if (type === 'VP8X') {
      if (offset !== 12 || length < 10 || (body[0] & 0x02)) throw broken();
      width = 1 + body.readUIntLE(4, 3);
      height = 1 + body.readUIntLE(7, 3);
      const chunk = Buffer.from(input.subarray(offset, end));
      chunk[8] &= 0x10; // Só o aviso de transparência fica; ICC, EXIF e XMP foram removidos.
      chunks.push(chunk);
    } else if (type === 'VP8 ' || type === 'VP8L') {
      frames++;
      let w = 0, h = 0;
      if (type === 'VP8 ') {
        if (length < 10 || body[3] !== 0x9d || body[4] !== 0x01 || body[5] !== 0x2a) throw broken();
        w = body.readUInt16LE(6) & 0x3fff;
        h = body.readUInt16LE(8) & 0x3fff;
      } else {
        if (length < 5 || body[0] !== 0x2f) throw broken();
        const bits = body.readUInt32LE(1);
        w = 1 + (bits & 0x3fff);
        h = 1 + ((bits >>> 14) & 0x3fff);
      }
      // As dimensões anunciadas no cabeçalho estendido têm de ser as do quadro.
      if (width && (width !== w || height !== h)) throw broken();
      width = w;
      height = h;
      sized(w, h);
      chunks.push(input.subarray(offset, end));
    } else if (type === 'ALPH') chunks.push(input.subarray(offset, end));
    offset = end;
  }
  if (frames !== 1) throw broken();
  sized(width, height);
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return { mime: 'image/webp', width, height, data: Buffer.concat([head, body]) };
}

export function sanitizeImage(input: Buffer): CleanImage {
  if (input.length > maxImageBytes) throw new InvalidImage('A imagem deve ter até 5 MB.', 413);
  if (input.length >= 8 && input.subarray(0, 8).equals(pngSignature)) return png(input);
  if (input.length >= 4 && input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff) return jpeg(input);
  if (input.length >= 20 && input.toString('latin1', 0, 4) === 'RIFF' && input.toString('latin1', 8, 12) === 'WEBP') return webp(input);
  throw new InvalidImage('Formato não aceito. Envie um print em PNG, JPEG ou WebP (SVG, GIF e outros não são aceitos).');
}

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const directory = (db: Database) => {
  if (!db.keyDir) throw new InvalidImage('Este servidor não tem diretório de dados para guardar imagens.', 503);
  return join(db.keyDir, 'feed-images');
};

/** Entra primeiro na fila de limpeza (com prazo) e só depois grava: quem confirmar a publicação tira da fila. */
export async function stageImage(db: Database, image: CleanImage) {
  const dir = directory(db);
  const id = randomUUID();
  await db.query("INSERT INTO post_image_purge (id, due_at) VALUES ($1, clock_timestamp() + interval '15 minutes')", [id]);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, id), image.data, { mode: 0o600, flag: 'wx' });
  return id;
}

export async function discardImage(db: Database, id: string) {
  await db.query('UPDATE post_image_purge SET due_at = clock_timestamp() WHERE id = $1', [id]);
  await purgeImages(db);
}

export async function readImage(db: Database, id: string) {
  if (!uuid.test(id) || !db.keyDir) return;
  return readFile(join(directory(db), id)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
}

// Apaga do disco o que a fila venceu. A linha fica travada até o arquivo sumir; falha ao apagar desfaz e tenta de novo depois.
export async function purgeImages(db: Database): Promise<number> {
  if (!db.keyDir) return 0;
  const dir = directory(db);
  return db.transaction(async tx => {
    const { rows } = await tx.query<{ id: string }>(`DELETE FROM post_image_purge WHERE id IN (
      SELECT id FROM post_image_purge WHERE due_at <= clock_timestamp() ORDER BY due_at LIMIT 500 FOR UPDATE SKIP LOCKED) RETURNING id`);
    for (const { id } of rows) await rm(join(dir, id), { force: true });
    if (db.backup) await purgeFromBackups(db.backup, rows.map(row => row.id));
    return rows.length;
  });
}
