import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';

test('inventário cobre cada tabela e coluna persistente das migrações', async t => {
  const { tables, other }: { tables: string[][]; other: string[][] } = JSON.parse(await readFile('compliance/lgpd/fields.json', 'utf8'));
  const db = await openDatabase();
  t.after(() => db.close());
  const { rows } = await db.query<{ name: string; fields: string }>(`
    SELECT table_name AS name, string_agg(column_name, ', ' ORDER BY ordinal_position) AS fields
    FROM information_schema.columns JOIN information_schema.tables USING (table_schema,table_name)
    WHERE table_schema='public' AND table_type='BASE TABLE' GROUP BY table_name ORDER BY table_name COLLATE "C"`);
  for (const record of [...tables, ...other]) {
    assert.equal(record.length, 6);
    assert(record.every(value => value.trim().length > 0));
  }
  assert.deepEqual(tables.map(([name, fields]) => ({ name, fields })), rows);
  execFileSync(process.execPath, ['scripts/data-dictionary.mjs', '--check']);
});

test('matriz LGPD preserva os 202 identificadores e totais por situação', async () => {
  const text = await readFile('compliance/LGPD_MATRIZ.md', 'utf8');
  const rows = text.split('\n').filter(line => line.startsWith('| LGPD-')).map(line => line.split('|').map(cell => cell.trim()));
  assert.deepEqual(rows.map(row => row[1]), Array.from({ length: 202 }, (_, i) => 'LGPD-' + String(i + 1).padStart(3, '0')));
  for (const status of new Set(rows.map(row => row[6]))) {
    assert(text.includes(`| ${status} | ${rows.filter(row => row[6] === status).length} |`), status);
  }
});
