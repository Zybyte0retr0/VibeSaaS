import { SaxesParser } from 'saxes';
import type { Database } from './database.ts';

type FeedEntry = { url: string; title: string };

export class InvalidFeed extends Error {}

function safeLink(value: string) {
  if (!value || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    return;
  }
}

export function parseRss(xml: string) {
  const parser = new SaxesParser();
  const entries = new Map<string, FeedEntry>();
  const stack: string[] = [];
  let channel = false;
  let item: { title: string; link: string } | undefined;
  let field: 'title' | 'link' | undefined;

  parser.on('doctype', () => { throw new InvalidFeed('O feed contém declaração DOCTYPE.'); });
  parser.on('error', () => { throw new InvalidFeed('XML inválido.'); });
  parser.on('opentag', ({ name }) => {
    stack.push(name);
    if (stack.length > 32) throw new InvalidFeed('O feed excede o limite de níveis XML.');
    if (stack.length === 1 && name !== 'rss') throw new InvalidFeed('Envie um documento RSS.');
    if (stack.join('/') === 'rss/channel') channel = true;
    if (stack.join('/') === 'rss/channel/item') item = { title: '', link: '' };
    if (item && stack.length === 4 && (name === 'title' || name === 'link')) field = name;
  });
  const text = (value: string) => {
    if (item && field) item[field] += value;
  };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', () => {
    if (stack.length === 4) field = undefined;
    if (stack.length === 3 && item) {
      const url = safeLink(item.link.trim());
      const title = item.title.trim().slice(0, 240);
      if (url && title && entries.size < 100) entries.set(url, { url, title });
      item = undefined;
    }
    stack.pop();
  });
  parser.write(xml).close();
  if (!channel || !entries.size) throw new InvalidFeed('O RSS não contém publicações com título e link válidos.');
  return [...entries.values()];
}

export async function importFeed(db: Database, account: string, entries: FeedEntry[]) {
  const result = await db.query(`
    INSERT INTO feed_entry (account_id, url, title)
    SELECT $1, imported.url, imported.title
    FROM jsonb_to_recordset($2::jsonb) AS imported(url text, title text)
    ON CONFLICT (account_id, url) DO NOTHING
  `, [account, JSON.stringify(entries)]);
  return result.affectedRows ?? 0;
}

export async function listFeed(db: Database, account: string) {
  const { rows } = await db.query<FeedEntry>(
    'SELECT url, title FROM feed_entry WHERE account_id = $1 ORDER BY imported_at DESC, url LIMIT 100',
    [account]
  );
  return rows;
}
