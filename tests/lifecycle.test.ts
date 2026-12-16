import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { eraseDueAccount } from '../apps/web/src/account-data.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { exportLedger, importLedger, LifecycleError, parseLedger, reapplyDeletions, syncLedgerFile } from '../apps/web/src/lifecycle.ts';
import { alive, deleteEverything, resurrect, seedLifecycle } from './lifecycle-seed.ts';

// Registro de exclusões e reaplicação após restauração (migração 1040). Dados sintéticos, PGlite.
const zero = { message: 0, reply: 0, direct: 0, communityMessage: 0, post: 0, comment: 0, request: 0 };

test('gatilhos gravam só tipo e identificador de cada exclusão, uma vez', async () => {
  const db = await openDatabase();
  try {
    const seed = await seedLifecycle(db);
    assert.equal((await db.query('SELECT 1 FROM deletion_ledger')).rows.length, 0, 'nasce vazio');
    await deleteEverything(db, seed);
    await db.query(`UPDATE message SET changed_at = clock_timestamp(), deleted_at = clock_timestamp() WHERE id = $1::bigint`, [seed.message]);
    const { rows } = await db.query<{ kind: string; ref: string; applied_at: Date | null }>('SELECT kind, ref, applied_at FROM deletion_ledger ORDER BY kind');
    assert.deepEqual(rows.map(row => row.kind), ['channel_message', 'community_message', 'direct_message', 'post', 'post_comment', 'privacy_request', 'thread_reply']);
    assert(rows.every(row => row.applied_at), 'gravadas pelo próprio banco já contam como aplicadas');
    const text = JSON.stringify(rows);
    for (const secret of ['sintética', 'example.test', 'Beto']) assert(!text.includes(secret), 'o registro não guarda conteúdo');
    assert.equal((await db.query(`SELECT 1 FROM deletion_ledger WHERE kind='channel_message'`)).rows.length, 1);
  } finally { await db.close(); }
});

test('restauração simulada: o que voltou à vida é apagado de novo, uma vez só, e o arquivo guarda a união', async () => {
  const db = await openDatabase();
  const dir = await mkdtemp(join(tmpdir(), 'tb-ledger-'));
  const file = join(dir, 'ledger.jsonl');
  try {
    const seed = await seedLifecycle(db);
    await deleteEverything(db, seed);
    const first = await syncLedgerFile(db, file);
    assert.equal(first.exported, 7);
    assert.equal((await stat(file)).isFile(), true);
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o077, 0, 'arquivo só do dono');
    // Backup antigo restaurado: conteúdo de volta e registro vazio no banco.
    await resurrect(db, seed);
    await db.query('DELETE FROM deletion_ledger');
    assert.deepEqual(Object.values(await alive(db, seed)), [1, 1, 1, 1, 1, 1, 1]);
    const second = await syncLedgerFile(db, file);
    assert.equal(second.imported, 7);
    assert.deepEqual(await alive(db, seed), zero);
    assert.equal(second.reapplied.channel_message, 1);
    assert.equal(second.reapplied.privacy_request, 1);
    const { rows: [after] } = await db.query<{ body: string }>('SELECT body FROM message WHERE id=$1::bigint', [seed.message]);
    assert.equal(after.body, '.', 'só o marcador de um caractere, como na exclusão original');
    // Idempotente: de novo, nada a fazer e o arquivo não perde entradas.
    const third = await syncLedgerFile(db, file);
    assert.equal(third.imported, 0);
    assert.equal(third.reapplied.checked, 0);
    assert.equal(third.exported, 7);
    // Reconferência completa não ressuscita nem apaga nada além do já apagado.
    const all = await reapplyDeletions(db, { all: true });
    assert.equal(all.checked, 7);
    assert.equal(all.post + all.channel_message + all.direct_message, 0);
  } finally { await db.close(); await rm(dir, { recursive: true, force: true }); }
});

test('conta apagada depois do backup é anonimizada de novo, sem esperar prazo nem recuar', async () => {
  const db = await openDatabase();
  try {
    const seed = await seedLifecycle(db);
    // Beto é só membro; Ana é dona de workspace com outra pessoa (a exclusão normal recusaria). O registro vem de fora.
    await importLedger(db, [{ kind: 'account', ref: seed.ana }]);
    const before = await eraseDueAccount(db, seed.ana);
    assert.equal(before.ok, false, 'sem prazo vencido a exclusão normal não age');
    const result = await reapplyDeletions(db);
    assert.equal(result.account, 1);
    const { rows: [account] } = await db.query<{ removed_at: Date | null; email: string; name: string }>('SELECT removed_at, email, name FROM account WHERE id=$1', [seed.ana]);
    assert(account.removed_at);
    assert.match(account.email, /@talkbyte\.invalid$/);
    assert.equal(account.name, 'Conta removida');
    assert.equal((await db.query('SELECT 1 FROM session WHERE account_id=$1', [seed.ana])).rows.length, 0);
    assert.equal((await db.query('SELECT 1 FROM workspace WHERE id=$1', [seed.workspace])).rows.length, 0);
    assert.equal((await db.query('SELECT 1 FROM session WHERE account_id=$1', [seed.beto])).rows.length, 1, 'outras contas intactas');
    assert.equal((await reapplyDeletions(db)).account, 0);
    assert.equal((await reapplyDeletions(db, { all: true })).account, 0, 'conta já removida não é refeita');
    assert.equal((await db.query(`SELECT 1 FROM deletion_ledger WHERE kind='account'`)).rows.length, 1);
  } finally { await db.close(); }
});

test('arquivo do registro: formato rígido, caminho absoluto e nada aplicado pela metade', async () => {
  assert.deepEqual(parseLedger('{"v":1,"kind":"post","ref":"12"}\n\n{"v":1,"kind":"account","ref":"11111111-2222-3333-4444-555555555555"}\n').length, 2);
  for (const bad of ['{"v":1,"kind":"post","ref":"1; DROP"}', '{"v":2,"kind":"post","ref":"1"}', '{"v":1,"kind":"other","ref":"1"}', 'não é json',
    '{"v":1,"kind":"post","ref":"1234567890123456789"}', '{"v":1,"kind":"post","ref":12}']) {
    assert.throws(() => parseLedger(bad), LifecycleError, bad);
  }
  const db = await openDatabase();
  const dir = await mkdtemp(join(tmpdir(), 'tb-ledger-'));
  try {
    await assert.rejects(syncLedgerFile(db, 'relativo.jsonl'), LifecycleError);
    const file = join(dir, 'ledger.jsonl');
    await writeFile(file, '{"v":1,"kind":"post","ref":"1"}\nlixo\n');
    await assert.rejects(syncLedgerFile(db, file), LifecycleError);
    assert.equal((await db.query('SELECT 1 FROM deletion_ledger')).rows.length, 0, 'arquivo inválido não importa nada');
    assert.equal(await readFile(file, 'utf8'), '{"v":1,"kind":"post","ref":"1"}\nlixo\n', 'e não é sobrescrito');
    assert.equal((await exportLedger(db)).text, '');
  } finally { await db.close(); await rm(dir, { recursive: true, force: true }); }
});

test('referência desconhecida no registro é aplicada sem erro e marcada', async () => {
  const db = await openDatabase();
  try {
    await importLedger(db, [{ kind: 'post', ref: '999999' }, { kind: 'privacy_request', ref: '11111111-2222-3333-4444-555555555555' }, { kind: 'account', ref: '11111111-2222-3333-4444-555555555555' }]);
    const result = await reapplyDeletions(db);
    assert.equal(result.checked, 3);
    assert.equal((await db.query('SELECT 1 FROM deletion_ledger WHERE applied_at IS NULL')).rows.length, 0);
  } finally { await db.close(); }
});

// Regressão (fase 3): `SELECT id::text ... ORDER BY id` ordenava pelo TEXTO (a coluna de saída tem o mesmo nome), então o registro com mais de
// 9 linhas saía fora de ordem e o "último id" do arquivo ficava errado. Com mais de um lote isso também pularia linhas.
test('registro de exclusões: exportação e reaplicação percorrem os ids em ordem numérica', async () => {
  const db = await openDatabase();
  try {
    await db.query(`INSERT INTO deletion_ledger (kind, ref, applied_at) SELECT 'post', n::text, NULL FROM generate_series(1, 25) n`);
    const { text, last } = await exportLedger(db);
    assert.equal(last, 25, 'o último id é o maior');
    assert.deepEqual(text.trim().split('\n').map(line => JSON.parse(line).ref), Array.from({ length: 25 }, (_, index) => String(index + 1)));
    const result = await reapplyDeletions(db, { all: true });
    assert.equal(result.checked, 25);
  } finally { await db.close(); }
});
