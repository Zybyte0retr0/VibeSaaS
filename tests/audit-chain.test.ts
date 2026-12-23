import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { recordAudit } from '../apps/web/src/audit.ts';
import { verifyChain } from '../apps/web/src/audit-chain.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { totpCode } from '../apps/web/src/two-factor.ts';

// Cadeia de hash da trilha (migração 1048): cada audit_event guarda o hash do anterior e do próprio conteúdo canônico.
const passphrase = 'test-only-passphrase';
const actor = '11111111-1111-4111-8111-111111111111';

async function fill(db: Database, count: number) {
  for (let i = 0; i < count; i++) await recordAudit(db, { action: i % 2 ? 'login.failure' : 'login.success', actor, targetKind: 'account', targetRef: actor, result: i % 2 ? 'denied' : 'ok' });
}
// Quem administra o banco consegue desligar o gatilho de imutabilidade: é exatamente o ataque que a cadeia precisa perceber.
async function tamper(db: Database, sql: string, params: unknown[] = []) {
  await db.transaction(async tx => {
    await tx.query('ALTER TABLE audit_event DISABLE TRIGGER audit_event_immutable');
    await tx.query(sql, params);
    await tx.query('ALTER TABLE audit_event ENABLE TRIGGER audit_event_immutable');
  });
}

test('cada evento novo entra encadeado: sequência contínua, prev_hash é o row_hash anterior e o primeiro parte de zeros', { timeout: 60000 }, async () => {
  const db = await openDatabase();
  try {
    await fill(db, 6);
    const { rows } = await db.query<{ chain_seq: string; prev_hash: string; row_hash: string }>('SELECT chain_seq::text, prev_hash, row_hash FROM audit_event ORDER BY chain_seq');
    assert.deepEqual(rows.map(row => row.chain_seq), ['1', '2', '3', '4', '5', '6']);
    assert.equal(rows[0].prev_hash, '0'.repeat(64));
    for (let i = 1; i < rows.length; i++) assert.equal(rows[i].prev_hash, rows[i - 1].row_hash);
    assert(rows.every(row => /^[0-9a-f]{64}$/.test(row.row_hash)));
    assert.equal(new Set(rows.map(row => row.row_hash)).size, 6);
    const report = await verifyChain(db);
    assert.deepEqual(report, { ok: true, checked: 6, before: 0, last: 6, head: rows[5].row_hash });
    // Inserções simultâneas continuam em fila única.
    await Promise.all(Array.from({ length: 12 }, () => fill(db, 1)));
    const again = await verifyChain(db);
    assert(again.ok && again.checked === 18 && again.last === 18);
  } finally { await db.close(); }
});

test('adulterar um registro é detectado e o PRIMEIRO elo quebrado é apontado', { timeout: 180000 }, async () => {
  const db = await openDatabase();
  try {
    await fill(db, 10);
    const head = async () => (await db.query<{ row_hash: string }>('SELECT row_hash FROM audit_event ORDER BY chain_seq DESC LIMIT 1')).rows[0].row_hash;
    const before = await head();
    // 1. Conteúdo: o evento 4 deixa de ser uma falha e vira sucesso.
    await tamper(db, "UPDATE audit_event SET result = 'ok' WHERE chain_seq = 4");
    let report = await verifyChain(db);
    assert(!report.ok);
    assert.equal(report.broken.seq, 4);
    assert.equal(report.broken.reason, 'content');
    assert.equal(report.checked, 3);
    // 2. Mais adiante também: continua apontando o primeiro (o 4).
    await tamper(db, "UPDATE audit_event SET actor_id = NULL WHERE chain_seq = 8");
    report = await verifyChain(db);
    assert(!report.ok && report.broken.seq === 4);
    // Desfazer o primeiro deixa o segundo como primeiro elo quebrado.
    await tamper(db, "UPDATE audit_event SET result = 'denied' WHERE chain_seq = 4");
    report = await verifyChain(db);
    assert(!report.ok && report.broken.seq === 8 && report.broken.reason === 'content');
    await tamper(db, 'UPDATE audit_event SET actor_id = $1 WHERE chain_seq = 8', [actor]);
    assert((await verifyChain(db)).ok);
    assert.equal(await head(), before);
    // 3. Encadeamento: prev_hash trocado.
    await tamper(db, "UPDATE audit_event SET prev_hash = repeat('a', 64) WHERE chain_seq = 6");
    report = await verifyChain(db);
    assert(!report.ok && report.broken.seq === 6 && report.broken.reason === 'link');
    await tamper(db, "UPDATE audit_event SET prev_hash = (SELECT row_hash FROM audit_event WHERE chain_seq = 5) WHERE chain_seq = 6");
    // 4. Linha apagada no meio: lacuna.
    await tamper(db, 'DELETE FROM audit_event WHERE chain_seq = 3');
    report = await verifyChain(db);
    assert(!report.ok && report.broken.seq === 4 && report.broken.reason === 'gap');
    // 5. Linha inserida por fora, sem hash, depois do começo da cadeia.
    const fresh = await openDatabase();
    try {
      await fill(fresh, 3);
      await fresh.transaction(async tx => {
        await tx.query('ALTER TABLE audit_event DISABLE TRIGGER audit_event_chain');
        await tx.query("INSERT INTO audit_event (actor_id, action, result) VALUES ($1, 'login.success', 'ok')", [actor]);
        await tx.query('ALTER TABLE audit_event ENABLE TRIGGER audit_event_chain');
      });
      const stray = await verifyChain(fresh);
      assert(!stray.ok && stray.broken.reason === 'unchained' && stray.broken.seq === null);
    } finally { await fresh.close(); }
  } finally { await db.close(); }
});

test('eventos anteriores à cadeia são contados à parte e a retenção do começo não quebra a verificação', { timeout: 60000 }, async () => {
  const db = await openDatabase();
  try {
    await db.transaction(async tx => {
      await tx.query('ALTER TABLE audit_event DISABLE TRIGGER audit_event_chain');
      await tx.query("INSERT INTO audit_event (at, actor_id, action, result) SELECT now() - make_interval(days => 400 + n), $1, 'login.success', 'ok' FROM generate_series(1, 3) n", [actor]);
      await tx.query('ALTER TABLE audit_event ENABLE TRIGGER audit_event_chain');
    });
    await db.query("INSERT INTO audit_event (at, actor_id, action, result) SELECT now() - make_interval(days => 300 + n), $1, 'login.failure', 'denied' FROM generate_series(1, 4) n", [actor]);
    await fill(db, 3);
    let report = await verifyChain(db);
    assert(report.ok && report.before === 3 && report.checked === 7);
    // Retenção ligada apaga o começo (antigos e os 4 de 300 dias): o primeiro elo restante vira âncora.
    const run = await runRetention(db, { TALKBYTE_RETENTION_AUDIT_TRAIL_DAYS: '180' });
    assert((run.audit_trail ?? 0) >= 7);
    report = await verifyChain(db);
    assert(report.ok);
    assert.equal(report.checked, 3);
    assert.equal(report.before, 0);
    // Uma nova gravação continua a cadeia a partir da ponta.
    await fill(db, 1);
    report = await verifyChain(db);
    assert(report.ok && report.checked === 4);
  } finally { await db.close(); }
});

test('rota: só responsável com 2FA; mostra a ponta, aponta a quebra, registra audit.verify e limita a frequência', { timeout: 90000 }, async () => {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const send = (method: string, path: string, fields: Record<string, string> = {}, cookie = '') => fetch(origin + path, {
    method, redirect: 'manual', body: method === 'POST' ? new URLSearchParams(fields) : undefined,
    headers: { Origin: origin, Cookie: cookie, ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }
  });
  const jar = (response: Response) => response.headers.getSetCookie().map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
  try {
    const sign = async (name: string) => {
      const r = await send('POST', '/register', { name, email: `${name}@example.test`, age: '1', password: passphrase, username: `${name}-dev` });
      const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [`${name}@example.test`]);
      return { cookie: jar(r), id: row.id };
    };
    const dan = await sign('dan');
    const ana = await sign('ana');
    process.env.TALKBYTE_PRIVACY_OFFICERS = dan.id;
    assert.equal((await send('GET', '/settings/privacy/audit/verify', {}, ana.cookie)).status, 404);
    assert.equal((await send('POST', '/settings/privacy/audit/verify', {}, ana.cookie)).status, 404);
    assert.equal((await send('GET', '/settings/privacy/audit/verify', {}, dan.cookie)).status, 403, 'sem 2FA');
    assert.equal((await send('POST', '/settings/privacy/audit/verify', {}, dan.cookie)).status, 403, 'sem 2FA');
    await send('POST', '/settings/2fa/start', { password: passphrase }, dan.cookie);
    const secret = db.secrets!.open((await db.query<{ secret: string }>('SELECT secret FROM account_totp WHERE account_id=$1', [dan.id])).rows[0].secret, `totp:${dan.id}`);
    await send('POST', '/settings/2fa/confirm', { code: totpCode(secret) }, dan.cookie);
    // Equivale a entrar de novo com o código: a sessão passa a valer como aberta com fator forte (privileged.ts).
    await db.query("UPDATE session SET auth_method = 'totp' WHERE account_id = $1", [dan.id]);
    const page = await (await send('GET', '/settings/privacy/audit/verify', {}, dan.cookie)).text();
    assert.match(page, /Verificar a cadeia agora/);
    const ok = await (await send('POST', '/settings/privacy/audit/verify', {}, dan.cookie)).text();
    assert.match(ok, /Cadeia íntegra/);
    assert.match(ok, /Hash da ponta \(sequência \d+\): <code class="wrap-code">[0-9a-f]{64}<\/code>/);
    assert.equal((await db.query("SELECT 1 FROM audit_event WHERE action = 'audit.verify' AND result = 'ok' AND actor_id = $1", [dan.id])).rows.length, 1);
    // Adulteração: a tela aponta a sequência e o motivo.
    const { rows: [target] } = await db.query<{ chain_seq: string; id: string }>("SELECT chain_seq::text, id::text FROM audit_event ORDER BY chain_seq LIMIT 1");
    await tamper(db, "UPDATE audit_event SET target_ref = 'adulterado' WHERE chain_seq = $1::bigint", [target.chain_seq]);
    const broken = await (await send('POST', '/settings/privacy/audit/verify', {}, dan.cookie)).text();
    assert.match(broken, /Cadeia quebrada/);
    assert(broken.includes(`sequência ${target.chain_seq}, evento ${target.id}`));
    assert.match(broken, /evento alterado/);
    assert.equal((await db.query("SELECT 1 FROM audit_event WHERE action = 'audit.verify' AND result = 'failed'")).rows.length, 1);
    // Limite: 4 por minuto por responsável.
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await send('POST', '/settings/privacy/audit/verify', {}, dan.cookie)).status);
    assert(statuses.includes(429));
  } finally { delete process.env.TALKBYTE_PRIVACY_OFFICERS; server.closeAllConnections(); server.close(); await db.close(); }
});

test('script de linha de comando: íntegra sai com 0; adulterada sai com 1 e aponta o elo; --head confere a ponta', { timeout: 120000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tb-chain-'));
  const data = join(dir, 'db');
  try {
    const db = await openDatabase(data, { keyDir: dir });
    await fill(db, 5);
    const { rows: [tip] } = await db.query<{ row_hash: string }>('SELECT row_hash FROM audit_event ORDER BY chain_seq DESC LIMIT 1');
    await db.close();
    const run = (...args: string[]) => spawnSync(process.execPath, ['scripts/verify-audit-chain.mjs', ...args], { encoding: 'utf8', env: { ...process.env, TALKBYTE_DATA: data } });
    const good = run();
    assert.equal(good.status, 0, good.stderr);
    assert.match(good.stdout, /Cadeia íntegra: 5 eventos/);
    assert(good.stdout.includes(tip.row_hash));
    assert.equal(run('--head', tip.row_hash).status, 0);
    const wrongHead = run('--head', 'b'.repeat(64));
    assert.equal(wrongHead.status, 1);
    assert.match(wrongHead.stderr, /NÃO confere/);
    assert.equal(run('--head', 'xyz').status, 2);
    const again = await openDatabase(data, { keyDir: dir });
    await tamper(again, "UPDATE audit_event SET result = 'failed' WHERE chain_seq = 2");
    await again.close();
    const bad = run();
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /CADEIA QUEBRADA: sequência 2, evento \d+: o conteúdo/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
