import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate, openDatabase } from '../apps/web/src/database.ts';
import { findProfile, insertAccount, normalizeUsername, PublicCodeExhausted, validNickname } from '../apps/web/src/identity.ts';
import { orderedMigrations, prepareMigration } from '../apps/web/src/migration-plan.ts';

test('usuário canônico aceita equivalentes NFKC e rejeita outros alfabetos e caracteres invisíveis', () => {
  assert.equal(normalizeUsername('  ＡｂＣ-９_K  '), 'abc-9_k');
  assert.equal(normalizeUsername('Teste'), 'teste');
  for (const raw of ['ab', 'a'.repeat(31), '-dev', '123', 'αna', 'аna', 'a\u200Bna', 'abſé', 'dev@test', 'a\u202Ebc']) {
    assert.equal(normalizeUsername(raw), undefined, raw);
  }
});

test('apelido filtra termos inteiros em português e inglês, disfarces e contatos', () => {
  for (const name of ['Equipe p.0.r.r.a hoje', 'ＦＵＣＫ', 'Sh!t', 'filho da puta', 'MÉRDA', 'a\u200Bb',
    'demo@example.test', 'demo＠example．test', 'demo @ example.test', '0000-0000', '٠٠٠٠-٠٠٠٠', 'https://example.test', 'x'.repeat(61), '  ']) {
    assert.equal(validNickname(name), false, name);
  }
  for (const name of ['Computação', 'Reputação', 'Scunthorpe', '星 🌙', 'Lua Nova', 'Ana']) {
    assert.equal(validNickname(name), true, name);
  }
});

test('colisão do código repete só a reserva necessária, para em cinco e não deixa conta parcial', async () => {
  const db = await openDatabase();
  try {
    const create = (handle: string, generate: () => string) => db.transaction(tx =>
      insertAccount(tx, handle + '@example.test', 'Lua', 'fixture', handle, true, generate));
    await create('primeiro', () => 'ABC12345678');
    let calls = 0;
    await create('abc12345678', () => ++calls === 1 ? 'ABC12345678' : 'DEF12345678');
    assert.equal(calls, 2);
    calls = 0;
    await assert.rejects(create('terceiro', () => { calls++; return 'ABC12345678'; }), PublicCodeExhausted);
    assert.equal(calls, 5);
    calls = 0;
    await assert.rejects(create('primeir0', () => { calls++; return 'GHI12345678'; }), { code: '23505' });
    assert.equal(calls, 1);
    assert.deepEqual((await db.query('SELECT username FROM account ORDER BY username')).rows,
      [{ username: 'abc12345678' }, { username: 'primeiro' }]);
    // Eleven characters may be a username on one account and a public code on another.
    assert.deepEqual(await findProfile(db, 'abc12345678', true),
      { name: 'Lua', username: 'primeiro', public_code: 'ABC12345678' });
    assert.deepEqual(await findProfile(db, 'ＡＢＣ12345678', false),
      { name: 'Lua', username: 'abc12345678', public_code: 'DEF12345678' });
    await db.exec("UPDATE account SET name='legacy@example.test' WHERE username='primeiro'");
    assert.equal(await findProfile(db, 'primeiro', false), undefined);
    assert.equal(await findProfile(db, 'ABC12345678', true), undefined);
  } finally {
    await db.close();
  }
});

test('1007 preserva grafias antigas e só libera a reserva ao sair o último titular', async () => {
  const db = new PGlite();
  try {
    await db.transaction(async tx => {
      await tx.exec(prepareMigration);
      for (const { version, sql } of orderedMigrations) {
        if (version > 1006) continue;
        await tx.exec(sql);
        await tx.query('INSERT INTO talkbyte_migration(version) VALUES ($1)', [version]);
      }
      await tx.exec(`INSERT INTO account(email,name,password,username,discoverable) VALUES
        ('first@example.test','Lua','fixture','charlie',true),
        ('other@example.test','Lua','fixture','char1ie',false)`);
    });
    const snapshot = async () => (await db.query('SELECT id,name,username,public_code,discoverable FROM account ORDER BY id')).rows;
    const before = await snapshot();
    await migrate(db);
    await migrate(db);
    assert.deepEqual(await snapshot(), before);
    await db.exec("UPDATE account SET username='charlie', name='Sol' WHERE username='charlie'");
    await assert.rejects(db.exec("UPDATE account SET username='chariie' WHERE username='charlie'"), { code: '23505' });
    const reserve = () => insertAccount(db, 'third@example.test', 'Lua', 'fixture', 'chariie', false);
    await assert.rejects(reserve(), { code: '23505' });
    await db.exec("UPDATE account SET username='outro' WHERE username='charlie'");
    await assert.rejects(reserve(), { code: '23505' });
    await db.exec("DELETE FROM account WHERE username='char1ie'");
    // Desde a 1076 quem trocou de nome ainda guarda o antigo por 90 dias; a chave só volta a ficar livre no fim do prazo.
    await assert.rejects(reserve(), { code: '23505' });
    await db.exec("UPDATE username_quarantine SET expires_at = now() - interval '1 second'");
    assert.ok(await reserve());
  } finally {
    await db.close();
  }
});
