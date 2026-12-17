import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';

test('inventário cobre cada tabela e coluna persistente das migrações', async t => {
  const records: string[][] = JSON.parse(await readFile('compliance/lgpd/fields.json', 'utf8'));
  const db = await openDatabase();
  t.after(() => db.close());
  const { rows } = await db.query<{ name: string; fields: string }>(`
    SELECT table_name AS name, string_agg(column_name, ', ' ORDER BY ordinal_position) AS fields
    FROM information_schema.columns JOIN information_schema.tables USING (table_schema,table_name)
    WHERE table_schema='public' AND table_type='BASE TABLE' GROUP BY table_name ORDER BY table_name COLLATE "C"`);
  for (const record of records) {
    assert.equal(record.length, 6);
    assert(record.every(value => value.trim().length > 0));
  }
  assert.deepEqual(records.map(([name, fields]) => ({ name, fields })), rows);
  execFileSync(process.execPath, ['scripts/data-dictionary.mjs', '--check']);
});
