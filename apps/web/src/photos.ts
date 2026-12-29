// Foto de perfil. Um GIF animado aparece parado em todo o app: o HTML e o JSON sempre apontam para a versão parada; o endereço
// animado vai só no atributo data-animated, que a janela da ligação usa enquanto a pessoa fala.
// Ordem de travas na escrita: sessão → linha da foto.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { lockSession } from './access-lock.ts';
import { hashToken } from './auth.ts';
import type { Database, Queryable } from './database.ts';
import { activeAccount, noBlock } from './feed-visibility.ts';
import { AnimatedImage, InvalidImage, sanitizeImage } from './feed-images.ts';
import { sanitizeGif } from './gif-images.ts';

export const maxPhotoBytes = 1024 * 1024;
export const maxGifBytes = 3 * 1024 * 1024;
export const maxPhotoSide = 2048;
export const photoTooLarge = 'A foto deve ter até 1 MB (GIF até 3 MB).';

export type PhotoInfo = { v: string; animated: boolean };
export type CleanPhoto = { mime: string; data: Buffer; still: Buffer | null; animated: boolean; width: number; height: number };

const onlyGif = () => new InvalidImage('Só GIF pode ser animado. Envie um GIF, ou uma imagem parada em PNG, JPEG ou WebP.');

// A reconstrução apaga o EXIF inteiro; numa foto de celular isso deitaria a imagem. Devolve só a orientação, em um bloco mínimo.
function jpegOrientation(input: Buffer) {
  for (let at = 2; at + 4 <= input.length && input[at] === 0xff && input[at + 1] !== 0xda;) {
    const length = input.readUInt16BE(at + 2);
    const body = input.subarray(at + 4, at + 2 + length);
    if (input[at + 1] === 0xe1 && body.length >= 14 && body.toString('latin1', 0, 6) === 'Exif\0\0') {
      const tiff = body.subarray(6);
      const little = tiff.toString('latin1', 0, 2) === 'II';
      const u16 = (from: number) => from + 2 <= tiff.length ? (little ? tiff.readUInt16LE(from) : tiff.readUInt16BE(from)) : 0;
      const first = tiff.length >= 8 ? (little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4)) : 0;
      for (let entry = first + 2, left = u16(first); left > 0 && entry + 12 <= tiff.length; entry += 12, left--) {
        const value = u16(entry + 8);
        if (u16(entry) === 0x0112) return value >= 2 && value <= 8 ? value : 0;
      }
      return 0;
    }
    at += 2 + length;
  }
  return 0;
}

function withOrientation(data: Buffer, orientation: number) {
  const exif = Buffer.from('ffe100224578696600004d4d002a000000080001011200030000000100000000' + '00000000', 'hex');
  exif.writeUInt16BE(orientation, 28);
  return Buffer.concat([data.subarray(0, 2), exif, data.subarray(2)]);
}

export function preparePhoto(input: Buffer): CleanPhoto {
  const signature = input.toString('latin1', 0, 6);
  const isGif = signature === 'GIF87a' || signature === 'GIF89a';
  if (input.length > (isGif ? maxGifBytes : maxPhotoBytes)) throw new InvalidImage(photoTooLarge, 413);
  if (isGif) {
    const gif = sanitizeGif(input);
    return { mime: 'image/gif', data: gif.data, still: gif.animated ? gif.still : null, animated: gif.animated, width: gif.width, height: gif.height };
  }
  const png = input.length >= 8 && input.toString('latin1', 1, 4) === 'PNG';
  const jpeg = input.length >= 4 && input[0] === 0xff && input[1] === 0xd8;
  const webp = input.length >= 21 && input.toString('latin1', 0, 4) === 'RIFF' && input.toString('latin1', 8, 12) === 'WEBP';
  if (!png && !jpeg && !webp) throw new InvalidImage('Formato não aceito. Envie PNG, JPEG, WebP ou GIF.');
  if (webp && input.toString('latin1', 12, 16) === 'VP8X' && (input[20] & 0x02)) throw onlyGif();
  let image;
  try { image = sanitizeImage(input); } catch (error) { throw error instanceof AnimatedImage ? onlyGif() : error; }
  if (image.width > maxPhotoSide || image.height > maxPhotoSide) {
    throw new InvalidImage(`Foto grande demais. Use até ${maxPhotoSide} pixels por lado.`, 413);
  }
  const orientation = jpeg ? jpegOrientation(input) : 0;
  return { mime: image.mime, data: orientation ? withOrientation(image.data, orientation) : image.data, still: null, animated: false, width: image.width, height: image.height };
}

export async function savePhoto(db: Database, account: string, token: string, photo: CleanPhoto) {
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return false;
    await tx.query(`INSERT INTO account_photo (account_id, mime, bytes, still, still_mime, animated, width, height) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (account_id) DO UPDATE SET version=gen_random_uuid(), mime=EXCLUDED.mime, bytes=EXCLUDED.bytes, still=EXCLUDED.still,
        still_mime=EXCLUDED.still_mime, animated=EXCLUDED.animated, width=EXCLUDED.width, height=EXCLUDED.height, updated_at=clock_timestamp()`,
    [account, photo.mime, photo.data, photo.still, photo.still ? 'image/gif' : null, photo.animated, photo.width, photo.height]);
    return true;
  });
}

export async function removePhoto(db: Database, account: string, token: string) {
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return false;
    await tx.query('DELETE FROM account_photo WHERE account_id=$1', [account]);
    return true;
  });
}

// Quem pode ver a foto de `p.account_id`; $1 é sempre quem lê. Bloqueio (nos dois sentidos) e bloqueio de dados valem em qualquer tela.
// Pelo Feed, só conta ativa que aparece lá: encontrável, publicou, comentou ou tem ligação de seguir com quem lê.
const feedVisible = `(${activeAccount('p.account_id')} AND (a.discoverable OR a.feed_people
    OR EXISTS (SELECT 1 FROM post q WHERE q.author_id=p.account_id AND q.removed_at IS NULL)
    OR EXISTS (SELECT 1 FROM post_comment c WHERE c.author_id=p.account_id AND c.removed_at IS NULL)
    OR EXISTS (SELECT 1 FROM account_follow f WHERE (f.follower_id=$1 AND f.followed_id=p.account_id) OR (f.follower_id=p.account_id AND f.followed_id=$1))))`;
const canSee = (feedPage: boolean) => `a.removed_at IS NULL AND (p.account_id=$1 OR (a.processing_blocked_at IS NULL AND ${noBlock('$1', 'p.account_id')} AND ${feedPage
  ? feedVisible
  : `(EXISTS (SELECT 1 FROM workspace_access x JOIN workspace_access y ON y.workspace_id=x.workspace_id WHERE x.account_id=$1 AND y.account_id=p.account_id)
    OR EXISTS (SELECT 1 FROM community_member x JOIN community_member y ON y.community_id=x.community_id
      WHERE x.account_id=$1 AND x.state='active' AND y.account_id=p.account_id AND y.state='active')
    OR EXISTS (SELECT 1 FROM direct_read_access d WHERE d.account_id=$1 AND d.peer_id=p.account_id)
    OR ${feedVisible})`}))`;

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const photoUrl = (account: string, photo: PhotoInfo) => `/avatars/${account}?v=${photo.v}`;
export const photoImage = (account: string, photo: PhotoInfo) => `<img src="${photoUrl(account, photo)}" alt="" width="40" height="40" loading="lazy"${
  photo.animated ? ` data-animated="/avatars/${account}/animated?v=${photo.v}"` : ''}>`;

// Os modelos marcam cada avatar de pessoa com data-avatar; aqui, com uma consulta por página, a marca vira foto ou some.
// Texto de pessoas sai sempre escapado, então a marca não pode ser forjada por uma mensagem.
const marker = /<span class="avatar" aria-hidden="true" data-avatar="([0-9a-f-]{36})">([^<]*)<\/span>/g;
// A foto de quem lê já vem com a sessão (getViewer): a barra lateral não custa consulta.
export async function renderAvatars(db: Queryable, viewer: { id: string; photo?: PhotoInfo }, content: string, feedPage: boolean) {
  const found = new Map<string, PhotoInfo>(viewer.photo ? [[viewer.id, viewer.photo]] : []);
  const ids = [...new Set(Array.from(content.matchAll(marker), match => match[1]))].filter(id => id !== viewer.id);
  if (ids.length) {
    const { rows } = await db.query<PhotoInfo & { account: string }>(`
      SELECT p.account_id::text AS account, p.version::text AS v, p.animated FROM account_photo p JOIN account a ON a.id=p.account_id
      WHERE p.account_id = ANY($2::uuid[]) AND ${canSee(feedPage)}`, [viewer.id, ids]);
    for (const row of rows) found.set(row.account, row);
  }
  return content.replace(marker, (_, account: string, initial: string) => {
    const photo = found.get(account);
    return `<span class="avatar" aria-hidden="true">${initial}${photo ? photoImage(account, photo) : ''}</span>`;
  });
}

// Mensagens ao vivo e ligação: quem já recebe a pessoa recebe a versão da foto; o endereço da imagem confere o acesso de novo.
export const livePhotos = (db: Queryable, rows: readonly { author_id?: string }[]) =>
  accountPhotos(db, rows.flatMap(row => row.author_id ? [row.author_id] : []));

export async function accountPhotos(db: Queryable, accounts: readonly string[]) {
  const ids = [...new Set(accounts)];
  if (!ids.length) return new Map<string, PhotoInfo>();
  const { rows: photos } = await db.query<PhotoInfo & { account: string }>(
    'SELECT account_id::text AS account, version::text AS v, animated FROM account_photo WHERE account_id = ANY($1::uuid[])', [ids]);
  return new Map(photos.map(({ account, v, animated }) => [account, { v, animated }]));
}

// O id da conta só sai junto de uma foto (é parte do endereço dela); sem foto o quadro continua como antes.
export function photoFields(photos: Map<string, PhotoInfo>, author?: string) {
  const photo = author ? photos.get(author) : undefined;
  return photo ? { author_id: author, photo } : { author_id: undefined };
}

// Sem permissão e sem foto respondem igual (false → 404). O navegador guarda por 60 s, só para aquela sessão (Vary: Cookie), para a
// troca parada/animada da ligação não piscar. Depois revalida: remoção e bloqueio valem em até um minuto nesse navegador.
export async function sendPhoto(db: Queryable, req: IncomingMessage, res: ServerResponse, viewer: string, account: string, moving: boolean) {
  if (!uuid.test(account)) return false;
  const { rows: [photo] } = await db.query<{ v: string; mime: string }>(`
    SELECT p.version::text AS v, p.mime FROM account_photo p JOIN account a ON a.id=p.account_id
    WHERE p.account_id=$2 AND ($3::boolean = false OR p.animated) AND ${canSee(false)}`, [viewer, account, moving]);
  if (!photo) return false;
  const headers: Record<string, string> = {
    ETag: `"${photo.v}${moving ? '-a' : ''}"`, 'Cache-Control': 'private, max-age=60', Vary: 'Cookie', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'none'"
  };
  if (req.headers['if-none-match'] === headers.ETag) {
    res.writeHead(304, headers).end();
    return true;
  }
  const { rows: [file] } = await db.query<{ data: Uint8Array }>(
    `SELECT ${moving ? 'bytes' : 'coalesce(still, bytes)'} AS data FROM account_photo WHERE account_id=$1 AND version=$2`, [account, photo.v]);
  if (!file) return false;
  res.writeHead(200, {
    ...headers, 'Content-Type': photo.mime, 'Content-Length': String(file.data.length),
    'Content-Disposition': `inline; filename="foto.${photo.mime.slice(6)}"`
  }).end(Buffer.from(file.data));
  return true;
}

export async function exportPhoto(db: Queryable, account: string) {
  const { rows: [photo] } = await db.query<{ mime: string; data: Uint8Array; animated: boolean; width: number; height: number; updated_at: Date }>(
    'SELECT mime, bytes AS data, animated, width, height, updated_at FROM account_photo WHERE account_id=$1', [account]);
  if (!photo) return null;
  const { data, ...rest } = photo;
  return { ...rest, data_base64: Buffer.from(data).toString('base64') };
}
