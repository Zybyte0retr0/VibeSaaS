import { appendFile, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Database, Queryable } from './database.ts';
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

export async function verifyForOfficer(db: Queryable, actor: string, token: string) {
  if (!isOfficer(actor)) throw new PrivacyError(404, 'Página indisponível.');
  await requireActiveFactor(db, actor, 'officer', token);
  return verifyChain(db);
}

// ---- Cópia externa do hash da ponta (TALKBYTE_AUDIT_HEAD_FILE) -----------------------------------------------------------------
// A cadeia sozinha não mostra o corte do final nem a recomposição inteira por quem administra o banco. O agendador de retenção anexa a um
// arquivo FORA do banco uma linha "<sequência> <hash da ponta> <data ISO>" cada vez que a ponta avança, e confere o arquivo inteiro contra o
// banco antes de escrever: na primeira execução depois da abertura e a cada rodada, e na tela de verificação. Guarde o arquivo onde o banco
// não alcança (outro disco ou máquina, ou só leitura para o usuário do banco). Só hashes e sequências: nenhum dado pessoal.
// Estados: off (variável ausente), empty (arquivo ainda vazio), ok (todas as linhas batem), pruned (linhas antigas já removidas pela retenção
// da trilha), cut (o arquivo conhece uma sequência que o banco já não tem na ponta: final cortado), altered (hash diferente na mesma sequência),
// unreadable (caminho inválido, arquivo grande demais ou ilegível). Em cut, altered e unreadable o arquivo NÃO é sobrescrito: é a evidência.

export type HeadState = 'off' | 'empty' | 'ok' | 'pruned' | 'cut' | 'altered' | 'unreadable';
export type HeadCheck = { state: HeadState; lines: number; fileSeq: number | null; dbSeq: number | null; wrote?: boolean };
export const headStateLabels: Record<HeadState, string> = {
  off: 'Cópia externa não configurada (defina TALKBYTE_AUDIT_HEAD_FILE).',
  empty: 'Arquivo da cópia externa ainda vazio; a primeira linha é gravada na próxima rodada do agendador.',
  ok: 'A cópia externa confere com a trilha.',
  pruned: 'A cópia externa confere; as linhas mais antigas já foram removidas da trilha pela retenção.',
  cut: 'ATENÇÃO: a cópia externa conhece eventos mais novos que a ponta da trilha no banco. O final da trilha pode ter sido cortado ou o banco foi restaurado de uma cópia antiga.',
  altered: 'ATENÇÃO: o hash guardado na cópia externa é diferente do hash desse evento no banco. A trilha pode ter sido reescrita.',
  unreadable: 'A cópia externa não pôde ser lida (caminho inválido, arquivo grande demais ou sem permissão).'
};
const maxHeadBytes = 256 * 1024;
const maxHeadLines = 1000;
const headLine = /^([1-9]\d{0,17}) ([0-9a-f]{64}) (\d{4}-\d{2}-\d{2}T[0-9:.]+Z)$/;

type HeadEntry = { seq: number; hash: string };

async function readHeadFile(file: string): Promise<HeadEntry[] | 'unreadable'> {
  if (!isAbsolute(file) || /[\0\r\n]/.test(file)) return 'unreadable';
  const known = await stat(file).catch((error: NodeJS.ErrnoException) => error.code === 'ENOENT' ? null : undefined);
  if (known === null) return [];
  if (!known || !known.isFile() || known.size > maxHeadBytes) return 'unreadable';
  const entries: HeadEntry[] = [];
  for (const line of (await readFile(file, 'utf8').catch(() => undefined) ?? '\u0000').split('\n')) {
    if (!line) continue;
    const found = headLine.exec(line);
    if (!found) return 'unreadable';
    entries.push({ seq: Number(found[1]), hash: found[2] });
  }
  return entries;
}

async function dbHead(db: Queryable) {
  const { rows: [row] } = await db.query<{ lo: string | null; hi: string | null; hash: string | null }>(`SELECT min(chain_seq)::text AS lo, max(chain_seq)::text AS hi,
    (SELECT row_hash FROM audit_event WHERE chain_seq IS NOT NULL ORDER BY chain_seq DESC LIMIT 1) AS hash FROM audit_event WHERE chain_seq IS NOT NULL`);
  return { lo: row?.lo ? Number(row.lo) : null, hi: row?.hi ? Number(row.hi) : null, hash: row?.hash ?? null };
}

export async function checkHeadFile(db: Queryable, file: string | undefined): Promise<HeadCheck> {
  if (!file) return { state: 'off', lines: 0, fileSeq: null, dbSeq: null };
  let entries: HeadEntry[] | 'unreadable';
  try { entries = await readHeadFile(file); } catch { entries = 'unreadable'; }
  if (entries === 'unreadable') return { state: 'unreadable', lines: 0, fileSeq: null, dbSeq: null };
  const head = await dbHead(db);
  const fileSeq = entries.length ? Math.max(...entries.map(item => item.seq)) : null;
  if (!entries.length) return { state: 'empty', lines: 0, fileSeq, dbSeq: head.hi };
  const { rows: found } = await db.query<{ seq: string; hash: string | null }>(
    `SELECT s.seq::text, e.row_hash AS hash FROM unnest($1::bigint[]) AS s(seq) LEFT JOIN audit_event e ON e.chain_seq = s.seq`, [entries.map(item => item.seq)]);
  const stored = new Map(found.map(row => [Number(row.seq), row.hash]));
  let pruned = false;
  for (const item of entries) {
    const hash = stored.get(item.seq) ?? null;
    if (hash === item.hash) continue;
    if (hash !== null) return { state: 'altered', lines: entries.length, fileSeq, dbSeq: head.hi };
    // Sem linha no banco: apagada pela retenção (abaixo da sequência mais baixa que resta) ou cortada do final (acima da ponta).
    if (head.lo !== null && item.seq < head.lo) { pruned = true; continue; }
    return { state: 'cut', lines: entries.length, fileSeq, dbSeq: head.hi };
  }
  return { state: pruned ? 'pruned' : 'ok', lines: entries.length, fileSeq, dbSeq: head.hi };
}

/** Confere e, se estiver tudo certo e a ponta avançou, anexa uma linha. Reescreve atomicamente (0600) quando o arquivo passa de 1000 linhas. */
export async function syncHeadFile(db: Database, file: string | undefined): Promise<HeadCheck> {
  const check = await checkHeadFile(db, file);
  if (!file || check.state === 'cut' || check.state === 'altered' || check.state === 'unreadable') return check;
  const head = await dbHead(db);
  if (head.hi === null || head.hash === null || (check.fileSeq !== null && head.hi <= check.fileSeq)) return check;
  const line = `${head.hi} ${head.hash} ${new Date().toISOString()}\n`;
  if (check.lines + 1 > maxHeadLines) {
    const keep = (await readFile(file, 'utf8')).split('\n').filter(Boolean).slice(-(maxHeadLines / 2));
    const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    try { await writeFile(temporary, keep.join('\n') + '\n' + line, { mode: 0o600, flag: 'wx' }); await rename(temporary, file); } catch (error) { await rm(temporary, { force: true }); throw error; }
  } else {
    await appendFile(file, line, { mode: 0o600 });
  }
  return { ...check, state: check.state === 'empty' ? 'ok' : check.state, lines: check.lines + 1, fileSeq: head.hi, wrote: true };
}
