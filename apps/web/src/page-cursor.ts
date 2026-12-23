// Paginação por cursor (chave de ordenação + desempate) no lugar de OFFSET: cada página custa o mesmo e itens novos não repetem nem pulam linhas.
// O cursor é só uma posição na lista. Cada página refaz os filtros e a conferência de acesso; um cursor forjado não mostra nada a mais.
export type PageCursor = { back: boolean; key: string; id: string };

export const encodeCursor = (key: string, id: string) => Buffer.from(JSON.stringify([key, id])).toString('base64url');

function decode(raw: string, valid: (key: string, id: string) => boolean) {
  if (raw.length > 8000 || !/^[\w-]+$/.test(raw)) return;
  try {
    const value: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!Array.isArray(value) || value.length !== 2) return;
    const [key, id] = value as unknown[];
    if (typeof key !== 'string' || typeof id !== 'string' || key.includes('\0') || id.includes('\0') || !valid(key, id)) return;
    return { key, id };
  } catch { return; }
}

/** `after` ou `before` da URL. undefined: primeira página; null: cursor inválido. */
export function readCursor(params: URLSearchParams, valid: (key: string, id: string) => boolean): PageCursor | null | undefined {
  const before = params.get('before');
  const raw = before ?? params.get('after');
  if (raw === null) return;
  const found = decode(raw, valid);
  return found ? { ...found, back: before !== null } : null;
}

/** `rows` vem com até size+1 linhas na direção do cursor. previous '' é a primeira página. */
export function cursorPage<T>(rows: T[], size: number, cursor: PageCursor | undefined, mark: (row: T) => string) {
  const items = rows.slice(0, size);
  const more = rows.length > size;
  if (cursor?.back) items.reverse();
  const previous = !cursor ? undefined : !items.length ? '' : cursor.back && !more ? undefined : `before=${mark(items[0])}`;
  const next = !items.length || !(cursor?.back || more) ? undefined : `after=${mark(items[items.length - 1])}`;
  return { items, previous, next };
}
