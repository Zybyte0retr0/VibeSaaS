import { randomBytes } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { eraseDueAccount } from './account-data.ts';
import type { Database, Queryable } from './database.ts';

// Ciclo de vida dos dados (LGPD, seção 10): registro de exclusões e reaplicação depois de uma restauração.
// O que o registro guarda: só tipo e identificador (id numérico ou uuid) do que foi apagado. Nunca texto, nome, e-mail nem hash.
// Por que existe: um backup restaurado traz de volta o que foi apagado depois dele. O registro vive no banco (gatilhos da 1040) e, se
// TALKBYTE_DELETION_LEDGER_FILE apontar um caminho, também num arquivo JSON por linha FORA do backup do banco; ao abrir, o servidor
// importa o arquivo e reaplica as exclusões que o banco restaurado não conhece. Reaplicar é idempotente (só age em linha ainda viva).

export const ledgerKinds = ['account', 'channel_message', 'thread_reply', 'direct_message', 'community_message', 'post', 'post_comment', 'privacy_request', 'recovery_key', 'recovery_pending', 'account_photo'] as const;
export type LedgerKind = typeof ledgerKinds[number];
export type LedgerEntry = { kind: LedgerKind; ref: string };

export class LifecycleError extends Error {}

const refPattern = /^(?:[0-9]{1,18}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const isKind = (value: unknown): value is LedgerKind => typeof value === 'string' && (ledgerKinds as readonly string[]).includes(value);
const maxFileBytes = 64 * 1024 * 1024;
const batchSize = 200;

// Linha do arquivo: {"v":1,"kind":"post","ref":"12"}. Qualquer linha fora do formato rejeita o arquivo inteiro (nada é aplicado pela metade).
export function parseLedger(text: string): LedgerEntry[] {
  const entries: LedgerEntry[] = [];
  for (const [index, line] of text.split('\n').entries()) {
    if (!line.trim()) continue;
    let value: unknown;
    try { value = JSON.parse(line); } catch { throw new LifecycleError(`Registro de exclusões: linha ${index + 1} não é JSON.`); }
    const entry = value as { v?: unknown; kind?: unknown; ref?: unknown } | null;
    if (!entry || entry.v !== 1 || !isKind(entry.kind) || typeof entry.ref !== 'string' || !refPattern.test(entry.ref)) {
      throw new LifecycleError(`Registro de exclusões: linha ${index + 1} fora do formato.`);
    }
    entries.push({ kind: entry.kind, ref: entry.ref });
  }
  return entries;
}

export async function exportLedger(db: Queryable): Promise<{ text: string; last: number }> {
  let cursor = '0';
  let last = 0;
  const lines: string[] = [];
  for (;;) {
    const { rows } = await db.query<{ id: string; kind: LedgerKind; ref: string }>(
      'SELECT id::text, kind, ref FROM deletion_ledger WHERE id > $1::bigint ORDER BY deletion_ledger.id LIMIT 5000', [cursor]);
    for (const row of rows) lines.push(JSON.stringify({ v: 1, kind: row.kind, ref: row.ref }));
    if (rows.length < 5000) { if (rows.length) last = Number(rows[rows.length - 1].id); break; }
    cursor = rows[rows.length - 1].id;
  }
  return { text: lines.length ? lines.join('\n') + '\n' : '', last };
}

// Entradas novas entram com applied_at nulo (ainda não reaplicadas). Devolve quantas eram desconhecidas.
export async function importLedger(db: Database, entries: LedgerEntry[]): Promise<number> {
  let added = 0;
  for (let start = 0; start < entries.length; start += 1000) {
    const part = entries.slice(start, start + 1000);
    const { rows } = await db.query<{ id: string }>(`INSERT INTO deletion_ledger (kind, ref)
      SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT (kind, ref) DO NOTHING RETURNING id`,
    [part.map(item => item.kind), part.map(item => item.ref)]);
    added += rows.length;
  }
  return added;
}

// SQL fixo por tipo. Cada UPDATE só toca linha que ainda está viva e deixa o mesmo estado da exclusão original.
const reapply: Record<Exclude<LedgerKind, 'account'>, string[]> = {
  channel_message: [
    `UPDATE message SET body = '.', deleted_at = clock_timestamp(), changed_at = clock_timestamp() WHERE id = ANY($1::bigint[]) AND deleted_at IS NULL`,
    'DELETE FROM mention WHERE message_id = ANY($1::bigint[])'],
  thread_reply: [`UPDATE channel_reply SET body = '.', deleted_at = clock_timestamp(), changed_at = clock_timestamp() WHERE id = ANY($1::bigint[]) AND deleted_at IS NULL`],
  direct_message: [`UPDATE direct_message SET body = '.', deleted_at = clock_timestamp(), changed_at = clock_timestamp() WHERE id = ANY($1::bigint[]) AND deleted_at IS NULL`],
  community_message: ['UPDATE community_message SET body = NULL, removed_at = clock_timestamp() WHERE id = ANY($1::bigint[]) AND removed_at IS NULL'],
  post: ['UPDATE post SET body = NULL, code = NULL, code_language = NULL, removed_at = clock_timestamp() WHERE id = ANY($1::bigint[]) AND removed_at IS NULL'],
  post_comment: ['UPDATE post_comment SET body = NULL, removed_at = clock_timestamp() WHERE id = ANY($1::bigint[]) AND removed_at IS NULL'],
  privacy_request: [`UPDATE privacy_request SET detail = NULL, contact = NULL, response = NULL, closed_at = COALESCE(closed_at, clock_timestamp()),
    status = CASE WHEN closed_at IS NULL THEN 'withdrawn' ELSE status END
    WHERE id = ANY($1::uuid[]) AND (detail IS NOT NULL OR contact IS NOT NULL OR response IS NOT NULL)`],
  // Chave ou pedido de recuperação já usado, trocado ou cancelado (migração 1079): apaga de novo, para não voltar a valer.
  recovery_key: ['DELETE FROM account_recovery_key WHERE id = ANY($1::uuid[])'],
  recovery_pending: ['DELETE FROM account_recovery_pending WHERE id = ANY($1::uuid[])'],
  // Foto removida, trocada ou tirada pela moderação (migração 1080): a referência é a versão antiga.
  account_photo: ['DELETE FROM account_photo WHERE version = ANY($1::uuid[])']
};

export type ReapplyResult = Record<LedgerKind, number> & { checked: number };

// Reaplica as exclusões ainda não aplicadas (ou todas, com all). Devolve quantas linhas VOLTARAM À VIDA e foram apagadas de novo
// (zero quando nada ressurgiu). Contas primeiro (cada uma em transação própria, mesma anonimização da exclusão normal), depois o resto em
// lotes sob uma trava consultiva de transação: duas reaplicações nunca andam juntas.
export async function reapplyDeletions(db: Database, options: { all?: boolean } = {}): Promise<ReapplyResult> {
  const result = Object.fromEntries([...ledgerKinds.map(kind => [kind, 0]), ['checked', 0]]) as ReapplyResult;
  let cursor = '0';
  for (;;) {
    const { rows } = await db.query<{ id: string; kind: LedgerKind; ref: string }>(
      'SELECT id::text, kind, ref FROM deletion_ledger WHERE id > $1::bigint AND ($2::boolean OR applied_at IS NULL) ORDER BY deletion_ledger.id LIMIT $3::int',
      [cursor, Boolean(options.all), batchSize]);
    if (!rows.length) break;
    cursor = rows[rows.length - 1].id;
    result.checked += rows.length;
    for (const row of rows.filter(item => item.kind === 'account')) {
      if ((await eraseDueAccount(db, row.ref, false, true)).ok) result.account++;
    }
    const done = await db.transaction(async tx => {
      const { rows: [lock] } = await tx.query<{ locked: boolean }>("SELECT pg_try_advisory_xact_lock(hashtext('talkbyte.lifecycle.reapply'), 1) AS locked");
      if (!lock?.locked) return false;
      for (const kind of ledgerKinds) {
        if (kind === 'account') continue;
        const refs = rows.filter(item => item.kind === kind).map(item => item.ref);
        if (!refs.length) continue;
        const [first, ...rest] = reapply[kind];
        result[kind] += (await tx.query(first, [refs])).affectedRows ?? 0;
        for (const sql of rest) await tx.query(sql, [refs]);
      }
      await tx.query('UPDATE deletion_ledger SET applied_at = clock_timestamp() WHERE id = ANY($1::bigint[]) AND applied_at IS NULL', [rows.map(item => item.id)]);
      return true;
    });
    if (!done) throw new LifecycleError('Outra reaplicação de exclusões está em andamento.');
    if (rows.length < batchSize) break;
  }
  return result;
}

export type SyncResult = { imported: number; reapplied: ReapplyResult; exported: number };

// Importa o arquivo (se existir), reaplica o que o banco não conhecia e regrava o arquivo com a união (escrita atômica, 0600).
// Sempre nessa ordem: exportar antes de importar apagaria do arquivo o que um banco restaurado ainda não sabe.
export async function syncLedgerFile(db: Database, file: string): Promise<SyncResult> {
  if (!isAbsolute(file) || /[\0\r\n]/.test(file)) throw new LifecycleError('TALKBYTE_DELETION_LEDGER_FILE precisa ser um caminho absoluto.');
  let imported = 0;
  const known = await stat(file).catch(() => undefined);
  if (known) {
    if (!known.isFile() || known.size > maxFileBytes) throw new LifecycleError('Arquivo do registro de exclusões inválido ou grande demais.');
    imported = await importLedger(db, parseLedger(await readFile(file, 'utf8')));
  }
  const reapplied = await reapplyDeletions(db);
  const { text } = await exportLedger(db);
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temporary, text, { mode: 0o600, flag: 'wx' });
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  return { imported, reapplied, exported: text ? text.split('\n').length - 1 : 0 };
}
