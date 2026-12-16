import type { Queryable } from './database.ts';
import { requireActiveFactor } from './privileged.ts';
import { isOfficer, PrivacyError } from './privacy.ts';

// Verificação do encadeamento por hash da trilha (migração 1048). O hash esperado de cada linha é calculado pelo PRÓPRIO banco com a mesma
// função do gatilho (talkbyte_audit_digest), então não existe segunda implementação que possa divergir. A verificação lê em páginas por
// chain_seq e aponta o PRIMEIRO elo quebrado: conteúdo alterado, linha apagada no meio (lacuna na sequência), encadeamento que não
// bate com a linha anterior, ou linha sem hash depois do começo da cadeia. Não detecta, por si só, o corte do final nem a
// recomposição completa por quem administra o banco: guarde uma cópia do hash da ponta (head) fora do banco e compare.

export type ChainBreak = { seq: number | null; id: string; reason: 'content' | 'link' | 'gap' | 'unchained' };
export type ChainReport =
  | { ok: true; checked: number; before: number; last: number | null; head: string | null }
  | { ok: false; checked: number; before: number; broken: ChainBreak };

export const breakLabels: Record<ChainBreak['reason'], string> = {
  content: 'o conteúdo do evento não bate com o hash guardado (evento alterado)',
  link: 'o encadeamento não bate com o evento anterior',
  gap: 'falta pelo menos um evento antes deste (apagado ou fora da ordem)',
  unchained: 'evento sem hash depois do começo da cadeia'
};

const pageSize = 1000;
type Row = { seq: string; id: string; prev_hash: string; row_hash: string; expected: string };

export async function verifyChain(db: Queryable): Promise<ChainReport> {
  const { rows: [edge] } = await db.query<{ first_id: string | null; before: number }>(`SELECT
    (SELECT min(id)::text FROM audit_event WHERE chain_seq IS NOT NULL) AS first_id,
    (SELECT count(*)::int FROM audit_event e WHERE chain_seq IS NULL AND id < COALESCE((SELECT min(id) FROM audit_event WHERE chain_seq IS NOT NULL), 9223372036854775807)) AS before`);
  const before = edge?.before ?? 0;
  // Linha sem hash que aparece DEPOIS da primeira linha da cadeia: gatilho desligado ou linha inserida por fora.
  const { rows: [stray] } = edge?.first_id ? await db.query<{ id: string }>('SELECT id::text FROM audit_event WHERE chain_seq IS NULL AND id > $1::bigint ORDER BY id LIMIT 1', [edge.first_id])
    : { rows: [] as { id: string }[] };
  let checked = 0, previous: Row | undefined, cursor = 0;
  for (;;) {
    const { rows } = await db.query<Row>(`SELECT chain_seq::text AS seq, id::text, prev_hash, row_hash,
      talkbyte_audit_digest(prev_hash, chain_seq, id, at, correlation_id, actor_id, action, target_kind, target_ref, result, ip_prefix, workspace_id) AS expected
      FROM audit_event WHERE chain_seq > $1::bigint ORDER BY chain_seq LIMIT $2::int`, [cursor, pageSize]);
    for (const row of rows) {
      const seq = Number(row.seq);
      if (previous && seq !== Number(previous.seq) + 1) return { ok: false, checked, before, broken: { seq, id: row.id, reason: 'gap' } };
      if (previous && row.prev_hash !== previous.row_hash) return { ok: false, checked, before, broken: { seq, id: row.id, reason: 'link' } };
      if (row.expected !== row.row_hash) return { ok: false, checked, before, broken: { seq, id: row.id, reason: 'content' } };
      previous = row; checked++; cursor = seq;
    }
    if (rows.length < pageSize) break;
  }
  if (stray) return { ok: false, checked, before, broken: { seq: null, id: stray.id, reason: 'unchained' } };
  return { ok: true, checked, before, last: previous ? Number(previous.seq) : null, head: previous?.row_hash ?? null };
}

export async function verifyForOfficer(db: Queryable, actor: string) {
  if (!isOfficer(actor)) throw new PrivacyError(404, 'Página indisponível.');
  await requireActiveFactor(db, actor, 'officer');
  return verifyChain(db);
}
