import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, scryptSync } from 'node:crypto';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { openDatabase } from '../apps/web/src/database.ts';
import { currentCost, hashPassword, needsRehash, PasswordBusy, passwordQueue, scryptCost, upgradePassword, verifyPassword } from '../apps/web/src/password.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Senhas: formato versionado, formato antigo, custo de produção, fila e regravação. Senhas e contas sintéticas.
const secret = 'test-only-passphrase';
const legacy = (password: string) => {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
};

test('custo reduzido só no executor de testes sobre o fonte; servidor compilado e execução normal usam o de produção', () => {
  assert.deepEqual(currentCost, { ln: 17, r: 8, p: 1 });
  assert.equal(scryptCost({}, 'file:///app/apps/web/src/password.ts'), currentCost);
  assert.equal(scryptCost({ NODE_TEST_CONTEXT: 'child-v8' }, 'file:///app/dist/apps/web/src/password.js'), currentCost);
  assert.equal(scryptCost({ NODE_ENV: 'test', TALKBYTE_SCRYPT_LN: '4' }, 'file:///app/apps/web/src/password.ts'), currentCost);
});

test('fora do executor de testes: N=2^17, formato antigo ainda entra e os três casos custam o mesmo', { timeout: 120_000 }, () => {
  const module = pathToFileURL(resolve('apps/web/src/password.ts')).href;
  const script = `
    const { hashPassword, verifyPassword, needsRehash } = await import(${JSON.stringify(module)});
    const current = await hashPassword(${JSON.stringify(secret)});
    const old = ${JSON.stringify(legacy(secret))};
    const times = {};
    const results = [];
    for (let round = 0; round < 3; round++) for (const [name, stored] of [['current', current], ['old', old], ['missing', undefined]]) {
      const start = performance.now();
      results.push(await verifyPassword(${JSON.stringify(secret)}, stored));
      times[name] = Math.min(times[name] ?? Infinity, performance.now() - start);
    }
    console.log(JSON.stringify({ current, rehash: [needsRehash(current), needsRehash(old)], results: results.slice(0, 3),
      wrong: [await verifyPassword('errada', current), await verifyPassword('errada', old)], times }));`;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' }));
  assert.match(out.current, /^scrypt\$ln=17,r=8,p=1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.deepEqual(out.rehash, [false, true]);
  assert.deepEqual(out.results, [true, true, false]);
  assert.deepEqual(out.wrong, [false, false]);
  const times = Object.values(out.times as Record<string, number>);
  assert.ok(Math.max(...times) < Math.min(...times) * 1.6, JSON.stringify(out.times));
});

test('hash ilegível ou com parâmetros abusivos não confere nem pede memória', async () => {
  const stored = await hashPassword(secret);
  assert.equal(await verifyPassword(secret, stored), true);
  for (const bad of ['', 'x', 'fixture', 'a:b', stored.replace(/ln=\d+/, 'ln=40'), stored.replace('r=8', 'r=99'), stored.replace(/p=1/, 'p=99')]) {
    assert.equal(await verifyPassword(secret, bad), false, bad.slice(0, 30));
    assert.equal(needsRehash(bad), true);
  }
});

test('fila: limita a concorrência, recusa o excedente e o que espera demais, e libera a vaga depois de erro', async () => {
  const run = passwordQueue(2, 3, 5000);
  let running = 0, peak = 0;
  const releases: Array<() => void> = [];
  const work = () => run(async () => {
    peak = Math.max(peak, ++running);
    await new Promise<void>(done => releases.push(done));
    running--;
  });
  const accepted = Array.from({ length: 5 }, work);
  const refused = await Promise.allSettled(Array.from({ length: 200 }, work));
  assert.ok(refused.every(item => item.status === 'rejected' && item.reason instanceof PasswordBusy));
  while (releases.length || running) { releases.shift()?.(); await new Promise(done => setImmediate(done)); }
  await Promise.all(accepted);
  assert.equal(peak, 2);

  const short = passwordQueue(1, 5, 20);
  let release = () => {};
  const held = short(() => new Promise<void>(done => { release = done; }));
  await assert.rejects(short(async () => {}), PasswordBusy);
  release();
  await held;
  await assert.rejects(short(async () => { throw new Error('falha'); }), /falha/);
  assert.equal(await short(async () => 'livre'), 'livre');
});

test('regravação é condicional: senha trocada no intervalo não é sobrescrita', async () => {
  const db = await openDatabase();
  try {
    const old = legacy(secret);
    const { rows: [account] } = await db.query<{ id: string }>(
      "INSERT INTO account (email, name, password, username) VALUES ('h@example.test','H',$1,'h-dev') RETURNING id", [old]);
    const changed = await hashPassword('outra-senha-bem-longa');
    await db.query('UPDATE account SET password = $2 WHERE id = $1', [account.id, changed]);
    assert.equal(await upgradePassword(db, account.id, secret, old), undefined);
    assert.equal((await db.query<{ password: string }>('SELECT password FROM account WHERE id = $1', [account.id])).rows[0].password, changed);
  } finally { await db.close(); }
});

test('login: hash antigo vale, é regravado só no acerto; com a fila cheia a resposta é 503 clara', { timeout: 120_000 }, async () => {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const old = legacy(secret);
    await db.query("INSERT INTO account (email, name, password, username) VALUES ('l@example.test','L',$1,'l-dev')", [old]);
    const login = (password: string) => fetch(origin + '/login', {
      method: 'POST', redirect: 'manual', headers: { Origin: origin }, body: new URLSearchParams({ email: 'l@example.test', password })
    });
    const stored = async () => (await db.query<{ password: string }>("SELECT password FROM account WHERE email = 'l@example.test'")).rows[0].password;
    assert.equal((await login('senha-errada-123')).status, 401);
    assert.equal(await stored(), old);
    assert.equal((await login(secret)).status, 303);
    assert.match(await stored(), /^scrypt\$ln=\d+,r=8,p=1\$/);
    assert.equal((await login(secret)).status, 303);

    // Ocupa a fila do processo com cálculos lentos (p alto) e entra durante a espera.
    const slow = `scrypt$ln=15,r=8,p=5$${'0'.repeat(32)}$${'0'.repeat(128)}`;
    const busy = Array.from({ length: 24 }, () => verifyPassword(secret, slow));
    const settled = Promise.allSettled(busy);
    const response = await login(secret);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('retry-after'), '5');
    assert.match(await response.text(), /ocupado conferindo senhas/);
    assert.ok((await settled).some(item => item.status === 'rejected' && item.reason instanceof PasswordBusy));
  } finally {
    server.close(); server.closeAllConnections(); await db.close();
  }
});
