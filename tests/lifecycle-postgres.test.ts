import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { eraseDueAccount } from '../apps/web/src/account-data.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { reapplyDeletions, syncLedgerFile } from '../apps/web/src/lifecycle.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { alive, deleteEverything, seedLifecycle } from './lifecycle-seed.ts';

// Exclusão que não ressurge depois de restaurar um backup, em PostgreSQL descartável (opt-in, como o ensaio de restauração):
//   TALKBYTE_TEST_SOCKET=/tmp/talkbyte-pg.XXXXXXXX. Dados sintéticos; os bancos e o dump são apagados no fim.
const run = promisify(execFile);
const socket = process.env.TALKBYTE_TEST_SOCKET;
function binary(name: string) {
  const dirs = [process.env.TALKBYTE_PG_BIN, ...(process.env.PATH ?? '').split(':')];
  if (existsSync('/usr/lib/postgresql')) dirs.push(...readdirSync('/usr/lib/postgresql').map(version => `/usr/lib/postgresql/${version}/bin`));
  return dirs.filter(Boolean).map(dir => `${dir}/${name}`).find(path => existsSync(path));
}
const dump = binary('pg_dump');
const restore = binary('pg_restore');
const skip = !socket || !dump || !restore ? 'defina TALKBYTE_TEST_SOCKET e tenha pg_dump/pg_restore para executar contra PostgreSQL descartável' : false;

test('PostgreSQL: pg_dump, exclusões depois do backup, pg_restore, reaplicação — nada volta', { skip, timeout: 240_000 }, async () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 8);
  const source = `lifecycle_src_${suffix}`;
  const target = `lifecycle_rst_${suffix}`;
  const connection = (database: string) => ({ host: socket, port: 5432, user: 'postgres', database, ssl: false });
  const admin = new Client(connection('postgres'));
  await admin.connect();
  const directory = await mkdtemp(join(tmpdir(), 'tb-lifecycle-'));
  const created: string[] = [];
  const open: { close(): Promise<void> }[] = [];
  try {
    for (const name of [source, target]) { await admin.query(`CREATE DATABASE ${name}`); created.push(name); }
    const db = await openPostgres(socket!, source, 'postgres');
    open.push(db);
    const seed = await seedLifecycle(db, 'pg');
    // Uma segunda conta com seu próprio workspace, que será excluída DEPOIS do backup.
    const { rows: [leaver] } = await db.query<{ id: string }>(`INSERT INTO account (email, name, password, username) VALUES ('sai@example.test','Sai','fixture','sai-dev') RETURNING id`);
    await db.query(`INSERT INTO workspace (owner_id, name) VALUES ($1,'Da Sai')`, [leaver.id]);
    const file = `${directory}/backup.dump`;
    await run(dump!, ['-h', socket!, '-p', '5432', '-U', 'postgres', '-Fc', '-f', file, source]);

    // Depois do backup: tudo é apagado, a conta é excluída e o registro vai para o arquivo externo.
    await deleteEverything(db, seed);
    await db.query(`UPDATE account SET deletion_requested_at = clock_timestamp() - interval '8 days', deletion_due_at = clock_timestamp() - interval '1 second' WHERE id=$1`, [leaver.id]);
    assert.equal((await eraseDueAccount(db, leaver.id)).ok, true);
    const ledgerFile = `${directory}/ledger.jsonl`;
    const written = await syncLedgerFile(db, ledgerFile);
    assert.equal(written.exported, 8, '7 exclusões de conteúdo + 1 conta');
    assert.deepEqual(Object.values(await alive(db, seed)), [0, 0, 0, 0, 0, 0, 0]);

    // Restauração do backup antigo: o conteúdo apagado está de volta (é o risco que a reaplicação fecha).
    await run(restore!, ['-h', socket!, '-p', '5432', '-U', 'postgres', '-d', target, '--exit-on-error', '--no-owner', file]);
    const restored = await openPostgres(socket!, target, 'postgres');
    open.push(restored);
    assert.deepEqual(Object.values(await alive(restored, seed)), [1, 1, 1, 1, 1, 1, 1], 'sem reaplicar, o backup traz tudo de volta');
    assert.equal((await restored.query('SELECT 1 FROM deletion_ledger')).rows.length, 0);
    assert.equal((await restored.query(`SELECT 1 FROM account WHERE id=$1 AND removed_at IS NULL`, [leaver.id])).rows.length, 1);

    const result = await syncLedgerFile(restored, ledgerFile);
    assert.equal(result.imported, 8);
    assert.equal(result.reapplied.account, 1);
    assert.deepEqual(Object.values(await alive(restored, seed)), [0, 0, 0, 0, 0, 0, 0], 'nada voltou');
    const { rows: [gone] } = await restored.query<{ email: string; removed_at: Date | null }>('SELECT email, removed_at FROM account WHERE id=$1', [leaver.id]);
    assert(gone.removed_at);
    assert.match(gone.email, /@talkbyte\.invalid$/);
    assert.equal((await restored.query(`SELECT 1 FROM workspace WHERE owner_id=$1`, [leaver.id])).rows.length, 0);
    // Contas que não foram excluídas seguem intactas, e repetir não muda nada.
    assert.equal((await restored.query(`SELECT 1 FROM account WHERE id=$1 AND removed_at IS NULL`, [seed.ana])).rows.length, 1);
    const again = await syncLedgerFile(restored, ledgerFile);
    assert.equal(again.imported, 0);
    assert.equal(again.exported, 8);
    const all = await reapplyDeletions(restored, { all: true });
    assert.equal(all.checked, 8);
    assert.equal(all.account + all.post + all.channel_message + all.privacy_request, 0);

    // Duas reaplicações ao mesmo tempo: uma delas recusa sem corromper nada.
    await restored.query(`DELETE FROM deletion_ledger`);
    const settled = await Promise.allSettled([syncLedgerFile(restored, ledgerFile), syncLedgerFile(restored, ledgerFile)]);
    assert(settled.some(item => item.status === 'fulfilled'));
    assert.deepEqual(Object.values(await alive(restored, seed)), [0, 0, 0, 0, 0, 0, 0]);
  } finally {
    for (const item of open.reverse()) await item.close().catch(() => {});
    for (const name of created) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await admin.end().catch(() => {});
    await rm(directory, { recursive: true, force: true });
  }
});

test('PostgreSQL: a retenção respeita a trava consultiva da tarefa e a pressão do pool', { skip, timeout: 120_000 }, async () => {
  const name = `lifecycle_ret_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
  const admin = new Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  const holder = new Client({ host: socket, port: 5432, user: 'postgres', database: name, ssl: false });
  try {
    const seed = await seedLifecycle(db, 'ret');
    await db.query(`INSERT INTO account_code_miss (account_id, at) VALUES ($1, clock_timestamp() - interval '30 days')`, [seed.ana]);
    // Outra instância já está com a tarefa code_miss (chave 12): esta execução a pula e não apaga nada.
    await holder.connect();
    await holder.query('BEGIN');
    await holder.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.retention'), 12)");
    const skipped = await runRetention(db, {});
    assert.equal(skipped.code_miss, -1);
    assert.equal((await db.query('SELECT 1 FROM account_code_miss')).rows.length, 1);
    await holder.query('COMMIT');
    const done = await runRetention(db, {});
    assert.equal(done.code_miss, 1);
    // Execuções simultâneas nunca apagam a mais nem falham.
    await db.query(`INSERT INTO account_code_miss (account_id, at) SELECT $1, clock_timestamp() - interval '30 days' FROM generate_series(1,120)`, [seed.ana]);
    const reports = await Promise.all([runRetention(db, {}, 25), runRetention(db, {}, 25), runRetention(db, {}, 25)]);
    assert.equal((await db.query('SELECT 1 FROM account_code_miss')).rows.length, 0);
    assert.equal(reports.reduce((sum, item) => sum + Math.max(item.code_miss, 0), 0), 120, 'cada linha foi apagada por exatamente uma execução');
  } finally {
    await holder.end().catch(() => {});
    await db.close().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await admin.end().catch(() => {});
  }
});
