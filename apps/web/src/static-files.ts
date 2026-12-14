import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

// Arquivos públicos (CSS, JS, ícones). Nada aqui depende da sessão. Os endereços não levam versão, então o cache é de
// revalidação: Cache-Control: no-cache + ETag (hash do conteúdo) responde 304 sem corpo, e o gzip é calculado uma vez.
// Se o arquivo mudar em disco (mtime ou tamanho), a entrada é recalculada na próxima requisição.
type Entry = { mtimeMs: number; size: number; body: Buffer; etag: string; packed?: Buffer };
const entries = new Map<string, Entry>();
const pack = promisify(gzip);
const compressible = /^(text\/|application\/(json|manifest\+json))/;
const minimumPackedSize = 1024;

async function load(file: URL): Promise<Entry> {
  const key = file.href;
  const info = await stat(file);
  const known = entries.get(key);
  if (known && known.mtimeMs === info.mtimeMs && known.size === info.size) return known;
  const body = await readFile(file);
  const entry: Entry = {
    mtimeMs: info.mtimeMs, size: info.size, body, etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`
  };
  entries.set(key, entry);
  return entry;
}

export async function sendStatic(req: IncomingMessage, res: ServerResponse, file: URL, contentType: string) {
  const entry = await load(file);
  const type = contentType.startsWith('image/') ? contentType : contentType + '; charset=utf-8';
  const headers: Record<string, string> = {
    'Content-Type': type, ETag: entry.etag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding'
  };
  const candidates = (req.headers['if-none-match'] ?? '').split(',').map(item => item.trim().replace(/^W\//, ''));
  if (candidates.includes(entry.etag) || candidates.includes('*')) {
    res.writeHead(304, headers).end();
    return;
  }
  const wantsGzip = /(?:^|[\s,])gzip(?:\s*;\s*q=(?!0(?:\.0+)?(?:,|$))[\d.]+)?\s*(?:,|$)/i.test(String(req.headers['accept-encoding'] ?? ''));
  if (wantsGzip && compressible.test(contentType) && entry.body.length >= minimumPackedSize) {
    entry.packed ??= await pack(entry.body, { level: 6 });
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': String(entry.packed.length) }).end(entry.packed);
    return;
  }
  res.writeHead(200, { ...headers, 'Content-Length': String(entry.body.length) }).end(entry.body);
}
