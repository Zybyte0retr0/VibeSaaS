import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { eraseDueAccount } from '../apps/web/src/account-data.ts';
import { hashToken } from '../apps/web/src/auth.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { sweepDeletions } from '../apps/web/src/deletion-sweep.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { base32Decode, base32Encode, hotp, totpCode, verifyTotp } from '../apps/web/src/two-factor.ts';

// 2FA (TOTP) e exclusão agendada, com contas sintéticas. Vetores da RFC 6238 (SHA-1, segredo ASCII "12345678901234567890").
const passphrase = 'test-only-passphrase';
const rfcSecret = base32Encode(Buffer.from('12345678901234567890'));

test('TOTP: vetores da RFC 6238 (8 dígitos da RFC e as mesmas passagens com 6 dígitos)', () => {
  const vectors: [number, string][] = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'],
    [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];
  const key = base32Decode(rfcSecret);
  assert.equal(key.toString(), '12345678901234567890');
  for (const [seconds, eight] of vectors) {
    assert.equal(hotp(key, Math.floor(seconds / 30), 8), eight, `T=${seconds}`);
    assert.equal(totpCode(rfcSecret, seconds * 1000), eight.slice(2), `6 dígitos em T=${seconds}`);
  }
  // Vetores da RFC 4226 (HOTP) para o contador.
  assert.equal(hotp(key, 0), '755224');
  assert.equal(hotp(key, 9), '520489');
});

test('TOTP: janela de ±1 passo, anti-replay e formato', () => {
  const now = 1_111_111_111_000; // passo 37037037
  const step = Math.floor(now / 30000);
  const at = (offset: number) => hotp(base32Decode(rfcSecret), step + offset);
  assert.equal(verifyTotp(rfcSecret, at(0), now, 0), step);
  assert.equal(verifyTotp(rfcSecret, at(-1), now, 0), step - 1);
  assert.equal(verifyTotp(rfcSecret, at(1), now, 0), step + 1);
  assert.equal(verifyTotp(rfcSecret, at(-2), now, 0), null);
  assert.equal(verifyTotp(rfcSecret, at(2), now, 0), null);
  // Replay: o mesmo passo (ou anterior) já usado não vale de novo.
  assert.equal(verifyTotp(rfcSecret, at(0), now, step), null);
  assert.equal(verifyTotp(rfcSecret, at(-1), now, step), null);
  assert.equal(verifyTotp(rfcSecret, at(1), now, step), step + 1);
  for (const bad of ['', '12345', '1234567', 'abcdef', '12 3456']) assert.equal(verifyTotp(rfcSecret, bad, now, 0), null);
});

async function setup() {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string>, cookie = '', requestOrigin = origin) => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual',
    headers: { Origin: requestOrigin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }
  });
  const get = (path: string, cookie = '') => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' });
  async function register(name: string) {
    const email = `${name.toLowerCase()}@example.test`;
    const response = await post('/register', { name, email, age: '1', password: passphrase, username: name.toLowerCase() + '-dev', visible: '1' });
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const { rows: [row] } = await db.query<{ id: string; username: string; ws: string }>(
      'SELECT a.id, a.username, w.id AS ws FROM account a JOIN workspace w ON w.owner_id=a.id WHERE a.email=$1', [email]);
    return { cookie, email, token: cookie.split('=')[1], ...row };
  }
  // Segunda sessão da mesma conta (outro aparelho), com cookie válido.
  async function otherSession(account: string) {
    const token = randomBytes(32).toString('base64url');
    await db.query('INSERT INTO session (token_hash, account_id) VALUES ($1,$2)', [hashToken(token), account]);
    return 'tb_session=' + token;
  }
  const secretOf = async (account: string) => db.secrets!.open((await db.query<{ secret: string }>('SELECT secret FROM account_totp WHERE account_id=$1', [account])).rows[0].secret, `totp:${account}`);
  const code = async (account: string) => { await db.query('UPDATE account_totp SET last_step=0 WHERE account_id=$1', [account]); return totpCode(await secretOf(account)); };
  // Ativa a 2FA pelas rotas e devolve os códigos de recuperação.
  async function enable(user: { id: string; cookie: string }) {
    assert.equal((await post('/settings/2fa/start', { password: passphrase }, user.cookie)).status, 200);
    const done = await post('/settings/2fa/confirm', { code: await code(user.id) }, user.cookie);
    assert.equal(done.status, 200);
    // Ativar troca o token da sessão que ativou.
    user.cookie = done.headers.get('set-cookie')?.split(';')[0] ?? user.cookie;
    return [...(await done.text()).matchAll(/<code>([A-Z2-7]{4}(?:-[A-Z2-7]{4}){3})<\/code>/g)].map(match => match[1]);
  }
  const close = async () => { server.closeAllConnections(); server.close(); await db.close(); };
  return { db, post, get, register, otherSession, secretOf, code, enable, close };
}

test('2FA: ativar exige senha e código; mostra chave e URI; 8 códigos de recuperação só em hash', { timeout: 60000 }, async () => {
  const { db, post, get, register, secretOf, code, close } = await setup();
  try {
    const ana = await register('Ana');
    assert.equal((await post('/settings/2fa/start', { password: passphrase })).status, 401);
    assert.equal((await post('/settings/2fa/start', { password: passphrase }, ana.cookie, 'http://evil.test')).status, 403);
    const wrong = await post('/settings/2fa/start', { password: 'senha-errada-123' }, ana.cookie);
    assert.equal(wrong.status, 403);
    assert.equal((await db.query('SELECT 1 FROM account_totp')).rows.length, 0);
    const started = await post('/settings/2fa/start', { password: passphrase }, ana.cookie);
    assert.equal(started.status, 200);
    const html = await started.text();
    const secret = await secretOf(ana.id);
    assert.match(secret, /^[A-Z2-7]{32}$/);
    assert(html.includes(secret.match(/.{4}/g)!.join(' ')), 'chave agrupada de 4 em 4');
    assert(html.includes(`otpauth://totp/TalkByte:${ana.username}?secret=${secret}&amp;issuer=TalkByte&amp;algorithm=SHA1&amp;digits=6&amp;period=30`));
    assert.match(html, /data-copy-target="totp-key"/);
    assert.doesNotMatch(html, /<img[^>]*qr/i);
    // Ainda pendente: não conta como ativa nem protege nada.
    assert.equal((await db.query('SELECT 1 FROM account_totp WHERE enabled_at IS NOT NULL')).rows.length, 0);
    const bad = await post('/settings/2fa/confirm', { code: '000000' }, ana.cookie);
    assert.equal(bad.status, 400);
    assert.match(await bad.text(), /Código inválido/);
    const ok = await post('/settings/2fa/confirm', { code: await code(ana.id) }, ana.cookie);
    assert.equal(ok.status, 200);
    const page = await ok.text();
    assert.equal(page.match(/verificação em duas etapas (?:foi )?ativada/gi)?.length, 1);
    const shown = [...page.matchAll(/<code>([A-Z2-7]{4}(?:-[A-Z2-7]{4}){3})<\/code>/g)].map(match => match[1]);
    assert.equal(shown.length, 8);
    assert.equal(new Set(shown).size, 8);
    assert.match(page, /única vez/);
    const { rows } = await db.query<{ salt: string; hash: string }>('SELECT salt, hash FROM account_recovery_code WHERE account_id=$1', [ana.id]);
    assert.equal(rows.length, 8);
    for (const row of rows) {
      assert.match(row.hash, /^[0-9a-f]{64}$/);
      assert(!shown.some(item => row.hash.includes(item.replaceAll('-', '')) || row.salt.includes(item)));
    }
    // Hash com sal: sha-256(sal:código).
    const plain = shown[0].replaceAll('-', '');
    assert(rows.some(row => row.hash === createHash('sha256').update(`${row.salt}:${plain}`).digest('hex')));
    // Os códigos nunca voltam a aparecer, nem a chave.
    const later = await (await get('/settings', ana.cookie)).text();
    assert(!shown.some(item => later.includes(item)));
    assert(!later.includes(secret));
    assert.match(later, /Ativada<\/strong> em/);
    assert.match(later, /Códigos de recuperação restantes: 8/);
    // Com 2FA ativa não se inicia outra.
    assert.equal((await post('/settings/2fa/start', { password: passphrase }, ana.cookie)).status, 409);
    assert.equal(await secretOf(ana.id), secret);
  } finally { await close(); }
});

test('2FA: ativar encerra as outras sessões e avisa; desativar exige sempre o código, sem janela inicial', { timeout: 60000 }, async () => {
  const { db, post, get, register, otherSession, code, enable, close } = await setup();
  try {
    const ana = await register('Ana');
    const before = await otherSession(ana.id);
    assert.doesNotMatch(await (await get('/dashboard', before)).text(), /duas etapas ativada/);
    const recovery = await enable(ana);
    assert.equal((await get('/dashboard', before)).status, 401, 'ativar encerra as outras sessões');
    const second = await otherSession(ana.id);
    const banner = await (await get('/dashboard', second)).text();
    assert.equal(banner.match(/verificação em duas etapas (?:foi )?ativada/gi)?.length, 1);
    assert.match(banner, /Não fui eu/);
    assert.match(banner, /Verificação em duas etapas ativada em <time datetime="[^"]+">[^<]+<\/time>\. Não foi você\? <a href="\/settings#password">Troque a senha<\/a> e avise o responsável pelo servidor: desativar exige um código da própria verificação\./);
    assert.equal((await post('/settings/alerts/seen', { id: 'all' }, second)).status, 303);
    const seen = await (await get('/dashboard', second)).text();
    assert.match(seen, /Verificação em duas etapas ativada em/);
    assert.doesNotMatch(seen, /Não fui eu/);
    // Recém-ativada: a senha sozinha não desativa (senha errada também não). O código de recuperação vale.
    assert.equal((await post('/settings/2fa/disable', { password: 'senha-errada-123' }, second)).status, 403);
    assert.equal((await post('/settings/2fa/disable', { password: passphrase }, second)).status, 400);
    assert.equal((await db.query('SELECT 1 FROM account_totp')).rows.length, 1);
    const off = await post('/settings/2fa/disable', { password: passphrase, code: recovery[0] }, second);
    assert.equal(off.status, 200);
    assert.equal((await get('/dashboard', ana.cookie)).status, 401, 'desativar encerra as outras sessões');
    ana.cookie = off.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await db.query('SELECT 1 FROM account_totp')).rows.length, 0);
    assert.equal((await db.query('SELECT 1 FROM account_recovery_code')).rows.length, 0);
    assert.doesNotMatch(await (await get('/dashboard', ana.cookie)).text(), /duas etapas ativada/);
    // Reativa e envelhece 8 dias: a regra é a mesma.
    const again = await enable(ana);
    await db.query("UPDATE account_totp SET enabled_at = clock_timestamp() - interval '8 days' WHERE account_id=$1", [ana.id]);
    const noCode = await post('/settings/2fa/disable', { password: passphrase }, ana.cookie);
    assert.equal(noCode.status, 400);
    assert.match(await noCode.text(), /Código inválido/);
    assert.equal((await post('/settings/2fa/disable', { password: passphrase, code: '000000' }, ana.cookie)).status, 400);
    assert.equal((await db.query('SELECT 1 FROM account_totp')).rows.length, 1);
    // Código de recuperação desativa (uso único, mas a 2FA some junto).
    const done = await post('/settings/2fa/disable', { password: passphrase, code: again[2] }, ana.cookie);
    assert.equal(done.status, 200);
    assert.equal((await db.query('SELECT 1 FROM account_totp')).rows.length, 0);
    ana.cookie = done.headers.get('set-cookie')!.split(';')[0];
    // E com TOTP.
    await enable(ana);
    await db.query("UPDATE account_totp SET enabled_at = clock_timestamp() - interval '8 days' WHERE account_id=$1", [ana.id]);
    assert.equal((await post('/settings/2fa/disable', { password: passphrase, code: await code(ana.id) }, ana.cookie)).status, 200);
    assert.equal((await db.query('SELECT 1 FROM account_totp')).rows.length, 0);
  } finally { await close(); }
});

test('2FA: código de recuperação vale uma vez; replay de TOTP recusado; 5 erros em 15 min bloqueiam a conta', { timeout: 60000 }, async () => {
  const { db, post, register, secretOf, code, enable, close } = await setup();
  try {
    const ana = await register('Ana');
    const recovery = await enable(ana);
    const request = (extra: Record<string, string>) => post('/settings/deletion/request', { password: passphrase, username: ana.username, ...extra }, ana.cookie);
    const cancel = async () => assert.equal((await post('/settings/deletion/cancel', { password: passphrase }, ana.cookie)).status, 303);
    // Sem código: recusado e nada agendado.
    assert.equal((await request({})).status, 403);
    assert.equal((await db.query('SELECT 1 FROM account WHERE id=$1 AND deletion_due_at IS NOT NULL', [ana.id])).rows.length, 0);
    // Recuperação funciona uma vez só (maiúsculas, minúsculas e espaços são normalizados).
    assert.equal((await request({ code: recovery[0].toLowerCase().replaceAll('-', ' ') })).status, 303);
    await cancel();
    const reused = await request({ code: recovery[0] });
    assert.equal(reused.status, 403);
    assert.match(await reused.text(), /Código inválido ou já usado/);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM account_recovery_code WHERE used_at IS NULL')).rows[0].n, 7);
    // Replay: o TOTP aceito não serve de novo (mesmo passo), mas um passo seguinte da janela serve.
    await db.query('UPDATE account_totp SET last_step=0');
    const totp = totpCode(await secretOf((await db.query<{ account_id: string }>('SELECT account_id FROM account_totp')).rows[0].account_id));
    assert.equal((await request({ code: totp })).status, 303);
    await cancel();
    assert.equal((await request({ code: totp })).status, 403);
    // Limite: 5 erradas em 15 min. A 6ª, mesmo correta, é recusada com 429.
    await db.query('DELETE FROM account_code_miss');
    for (let i = 0; i < 5; i++) assert.equal((await request({ code: '00000' + i })).status, 403);
    const limited = await request({ code: await code(ana.id) });
    assert.equal(limited.status, 429);
    assert.match(await limited.text(), /Muitas tentativas/);
    assert.equal((await db.query('SELECT 1 FROM account WHERE id=$1 AND deletion_due_at IS NOT NULL', [ana.id])).rows.length, 0);
    // O limite vale também para desativar depois da carência (mesmo contador por conta) e passa depois de 15 min.
    await db.query("UPDATE account_totp SET enabled_at = clock_timestamp() - interval '8 days'");
    assert.equal((await post('/settings/2fa/disable', { password: passphrase, code: '123456' }, ana.cookie)).status, 429);
    await db.query("UPDATE account_code_miss SET at = at - interval '16 minutes'");
    assert.equal((await request({ code: await code(ana.id) })).status, 303);
    assert.equal((await db.query('SELECT 1 FROM account_code_miss')).rows.length, 0);
  } finally { await close(); }
});

test('exclusão agendada: sem 2FA agenda sem apagar; cancelar só com senha; outras sessões veem o banner; exportar segue', { timeout: 60000 }, async () => {
  const { db, post, get, register, otherSession, close } = await setup();
  try {
    const ana = await register('Ana');
    const second = await otherSession(ana.id);
    const before = await (await get('/settings', ana.cookie)).text();
    assert.match(before, /Recomendado:<\/strong> ative a verificação em duas etapas/);
    assert.match(before, /não apaga nada na hora/);
    assert.doesNotMatch(await (await get('/dashboard', second)).text(), /Exclusão agendada/);
    const scheduled = await post('/settings/deletion/request', { password: passphrase, username: ana.username }, ana.cookie);
    assert.equal(scheduled.status, 303);
    // Nada apagado; as duas sessões seguem; o banner vermelho aparece em páginas variadas da outra sessão.
    assert.equal((await db.query('SELECT 1 FROM account WHERE id=$1 AND removed_at IS NULL AND email=$2', [ana.id, ana.email])).rows.length, 1);
    assert.equal((await db.query('SELECT 1 FROM session WHERE account_id=$1', [ana.id])).rows.length, 2);
    for (const path of ['/dashboard', '/settings', '/profile', '/workspaces', '/']) {
      const response = await get(path, second);
      assert.equal(response.status, 200, path);
      const text = await response.text();
      assert.match(text, /<div class="account-banner account-banner-danger"[^>]*>[\s\S]*Exclusão agendada para <time datetime="[^"]+">\d{2}\/\d{2}\/\d{4}[^<]*<\/time>\.<\/strong> <a href="\/settings#cancel-deletion">Cancelar<\/a>/, path);
    }
    const settings = await (await get('/settings', second)).text();
    assert.match(settings, /action="\/settings\/deletion\/cancel"/);
    assert.doesNotMatch(settings, /action="\/settings\/deletion\/request"/);
    // Exportar continua disponível durante a carência.
    assert.equal((await post('/settings/export', { password: passphrase }, second)).status, 200);
    // Pedir de novo é idempotente (não estende o prazo).
    const { rows: [first] } = await db.query<{ due: Date }>('SELECT deletion_due_at AS due FROM account WHERE id=$1', [ana.id]);
    assert.equal((await post('/settings/deletion/request', { password: passphrase, username: ana.username }, ana.cookie)).status, 303);
    assert.deepEqual((await db.query<{ due: Date }>('SELECT deletion_due_at AS due FROM account WHERE id=$1', [ana.id])).rows[0].due, first.due);
    // Cancelar: senha errada falha; só a senha cancela, mesmo da outra sessão.
    assert.equal((await post('/settings/deletion/cancel', { password: 'senha-errada-123' }, second)).status, 403);
    assert.equal((await db.query('SELECT 1 FROM account WHERE id=$1 AND deletion_due_at IS NOT NULL', [ana.id])).rows.length, 1);
    assert.equal((await post('/settings/deletion/cancel', { password: passphrase }, second)).status, 303);
    assert.deepEqual((await db.query('SELECT deletion_requested_at, deletion_due_at, deletion_block_kind FROM account WHERE id=$1', [ana.id])).rows,
      [{ deletion_requested_at: null, deletion_due_at: null, deletion_block_kind: null }]);
    assert.doesNotMatch(await (await get('/dashboard', ana.cookie)).text(), /Exclusão agendada/);
  } finally { await close(); }
});

test('exclusão agendada com 2FA ativa exige código (TOTP ou recuperação), mesmo nos 7 primeiros dias; cancelar não exige', { timeout: 60000 }, async () => {
  const { db, post, register, code, enable, close } = await setup();
  try {
    const ana = await register('Ana');
    await enable(ana);
    const form = { password: passphrase, username: ana.username };
    assert.equal((await post('/settings/deletion/request', form, ana.cookie)).status, 403);
    assert.equal((await post('/settings/deletion/request', { ...form, code: '123456' }, ana.cookie)).status, 403);
    assert.equal((await post('/settings/deletion/request', { ...form, username: 'outro', code: await code(ana.id) }, ana.cookie)).status, 400);
    assert.equal((await db.query('SELECT 1 FROM account WHERE id=$1 AND deletion_due_at IS NOT NULL', [ana.id])).rows.length, 0);
    assert.equal((await post('/settings/deletion/request', { ...form, code: await code(ana.id) }, ana.cookie)).status, 303);
    assert.equal((await db.query('SELECT 1 FROM account WHERE id=$1 AND deletion_due_at IS NOT NULL', [ana.id])).rows.length, 1);
    assert.equal((await post('/settings/deletion/cancel', { password: passphrase }, ana.cookie)).status, 303);
  } finally { await close(); }
});

test('sair das outras sessões: encerra as demais e mantém a atual', { timeout: 60000 }, async () => {
  const { post, get, register, otherSession, close } = await setup();
  try {
    const ana = await register('Ana');
    const beto = await register('Beto');
    const second = await otherSession(ana.id);
    const betoSecond = await otherSession(beto.id);
    assert.match(await (await get('/settings', ana.cookie)).text(), /Há 1 outra sessão aberta/);
    assert.equal((await post('/settings/sessions/revoke-others', {}, '')).status, 401);
    assert.equal((await post('/settings/sessions/revoke-others', {}, ana.cookie)).status, 200);
    assert.equal((await get('/settings', second)).status, 401);
    assert.equal((await get('/settings', ana.cookie)).status, 200);
    assert.equal((await get('/settings', betoSecond)).status, 200);
  } finally { await close(); }
});

test('varredura: exclui as vencidas, preserva as não vencidas e as bloqueadas; rota antiga não existe', { timeout: 60000 }, async () => {
  const { db, post, register, close } = await setup();
  try {
    const ana = await register('Ana');
    const beto = await register('Beto');
    const caio = await register('Caio');
    const dono = await register('Dono');
    const eve = await register('Eve');
    await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member')", [dono.ws, eve.id]);
    for (const user of [ana, beto, caio]) assert.equal((await post('/settings/deletion/request', { password: passphrase, username: user.username }, user.cookie)).status, 303);
    // Dono com membros no vencimento (a conta "dono" também pediu): não é excluído.
    assert.equal((await post('/settings/deletion/request', { password: passphrase, username: dono.username }, dono.cookie)).status, 303);
    const lapse = "UPDATE account SET deletion_due_at = clock_timestamp() - interval '1 minute' WHERE id = ANY($1::uuid[])";
    await db.query(lapse, [[ana.id, beto.id, dono.id]]);
    assert.equal(await sweepDeletions(db), 2);
    const state = async (id: string) => (await db.query<{ removed: boolean; due: boolean; kind: string | null; name: string }>(
      'SELECT removed_at IS NOT NULL AS removed, deletion_due_at IS NOT NULL AS due, deletion_block_kind AS kind, name FROM account WHERE id=$1', [id])).rows[0];
    assert.equal((await state(ana.id)).removed, true);
    assert.equal((await state(beto.id)).removed, true);
    assert.deepEqual(await state(caio.id), { removed: false, due: true, kind: null, name: 'Caio' });
    // Dono com membro: segue agendada com o motivo e fora da fila por uma hora.
    assert.deepEqual(await state(dono.id), { removed: false, due: true, kind: 'workspace', name: 'Dono' });
    await db.query("UPDATE account SET deletion_due_at = clock_timestamp() - interval '1 minute' WHERE id=$1", [dono.id]);
    assert.equal(await sweepDeletions(db), 0);
    assert.deepEqual(await state(dono.id), { removed: false, due: true, kind: 'workspace', name: 'Dono' });
    assert.deepEqual(await eraseDueAccount(db, dono.id), { ok: false, reason: 'workspace', name: 'Workspace de Dono' });
    // Em retry (1 h): a varredura não insiste; passado o retry e sem membros, exclui.
    await db.query('DELETE FROM membership WHERE workspace_id=$1 AND account_id=$2', [dono.ws, eve.id]);
    assert.equal(await sweepDeletions(db), 0);
    await db.query("UPDATE account SET deletion_retry_at = clock_timestamp() - interval '1 second' WHERE id=$1", [dono.id]);
    assert.equal(await sweepDeletions(db), 1);
    assert.equal((await state(dono.id)).removed, true);
    // Vencida mas cancelada antes da varredura: não é excluída.
    await db.query("UPDATE account SET deletion_due_at = clock_timestamp() - interval '1 minute' WHERE id=$1", [caio.id]);
    assert.equal((await post('/settings/deletion/cancel', { password: passphrase }, caio.cookie)).status, 303);
    assert.equal(await sweepDeletions(db), 0);
    assert.equal((await state(caio.id)).removed, false);
    // Rota antiga de exclusão imediata não existe.
    assert.equal((await post('/settings/delete', { password: passphrase, username: caio.username }, caio.cookie)).status, 404);
    assert.doesNotMatch(readFileSync(new URL('../apps/web/src/server.ts', import.meta.url), 'utf8'), /'\/settings\/delete'/);
  } finally { await close(); }
});

test('conta excluída perde 2FA, recuperação e tentativas; anonimização limpa o agendamento', { timeout: 60000 }, async () => {
  const { db, post, register, code, enable, close } = await setup();
  try {
    const ana = await register('Ana');
    await enable(ana);
    await post('/settings/deletion/request', { password: passphrase, username: ana.username, code: '000000' }, ana.cookie);
    assert.equal((await post('/settings/deletion/request', { password: passphrase, username: ana.username, code: await code(ana.id) }, ana.cookie)).status, 303);
    await db.query("UPDATE account SET deletion_due_at = clock_timestamp() - interval '1 minute' WHERE id=$1", [ana.id]);
    assert.equal(await sweepDeletions(db), 1);
    for (const table of ['account_totp', 'account_recovery_code', 'account_code_miss']) {
      assert.equal((await db.query(`SELECT 1 FROM ${table} WHERE account_id=$1`, [ana.id])).rows.length, 0, table);
    }
    assert.deepEqual((await db.query('SELECT deletion_requested_at, deletion_due_at, deletion_retry_at FROM account WHERE id=$1', [ana.id])).rows,
      [{ deletion_requested_at: null, deletion_due_at: null, deletion_retry_at: null }]);
  } finally { await close(); }
});

test('segredos da 2FA não saem na exportação nem na tela de configurações depois da ativação', { timeout: 60000 }, async () => {
  const { post, get, register, secretOf, enable, close } = await setup();
  try {
    const ana = await register('Ana');
    const codes = await enable(ana);
    const secret = await secretOf(ana.id);
    const exported = await (await post('/settings/export', { password: passphrase }, ana.cookie)).text();
    assert(!exported.includes(secret));
    assert(!codes.some(item => exported.includes(item)));
    assert(!(await (await get('/settings', ana.cookie)).text()).includes(secret));
  } finally { await close(); }
});

const newPassphrase = 'outra-senha-bem-longa-9';
const login = (post: (path: string, fields: Record<string, string>) => Promise<Response>, email: string, password: string) => post('/login', { email, password });

test('troca de senha: exige a atual, regras de força e confirmação; derruba as outras sessões e mantém a atual', { timeout: 60000 }, async () => {
  const { db, post, get, register, otherSession, close } = await setup();
  try {
    const ana = await register('Ana');
    const second = await otherSession(ana.id);
    const change = (fields: Record<string, string>, cookie = ana.cookie) => post('/settings/password', fields, cookie);
    const ok = { current: passphrase, password: newPassphrase, confirm: newPassphrase };
    assert.equal((await change(ok, '')).status, 401);
    assert.equal((await post('/settings/password', ok, ana.cookie, 'http://evil.test')).status, 403);
    assert.equal((await change({ ...ok, current: 'senha-errada-123' })).status, 403);
    for (const bad of [{ password: 'curta', confirm: 'curta' }, { confirm: 'diferente-da-nova-1' }, { password: passphrase, confirm: passphrase },
      { password: 'x'.repeat(129), confirm: 'x'.repeat(129) }]) {
      const response = await change({ ...ok, ...bad });
      assert.equal(response.status, 400, JSON.stringify(Object.keys(bad)));
    }
    assert.equal((await login(post, ana.email, newPassphrase)).status, 401);
    // Agenda a exclusão antes, para provar que a troca não a cancela e avisa.
    assert.equal((await post('/settings/deletion/request', { password: passphrase, username: ana.username }, ana.cookie)).status, 303);
    const done = await change(ok);
    assert.equal(done.status, 200);
    const text = await done.text();
    assert.match(text, /Senha alterada\. 1 outra sessão foi encerrada\./);
    assert.match(text, /exclusão da conta continua agendada para/);
    assert.equal((await get('/settings', second)).status, 401);
    assert.equal((await get('/settings', ana.cookie)).status, 200);
    assert.equal((await db.query('SELECT 1 FROM account WHERE id=$1 AND deletion_due_at IS NOT NULL', [ana.id])).rows.length, 1);
    assert.equal((await login(post, ana.email, passphrase)).status, 401);
    // Login só depois de sair: a sessão atual vale, então use outra conta de navegador.
    await post('/logout', {}, ana.cookie);
    assert.equal((await login(post, ana.email, newPassphrase)).status, 303);
    assert.doesNotMatch(await (await get('/dashboard', (await login(post, ana.email, newPassphrase)).headers.get('set-cookie')!.split(';')[0])).text(), /troque a senha/);
  } finally { await close(); }
});

test('troca de senha com 2FA: código sempre exigido, mesmo recém-ativada; erros contam no limite de códigos', { timeout: 60000 }, async () => {
  const { post, register, code, enable, close } = await setup();
  try {
    const ana = await register('Ana');
    await enable(ana);
    const form = { current: passphrase, password: newPassphrase, confirm: newPassphrase };
    // Recém-ativada: a senha sozinha não troca; o código troca.
    assert.equal((await post('/settings/password', form, ana.cookie)).status, 403);
    const first = await post('/settings/password', { ...form, code: await code(ana.id) }, ana.cookie);
    assert.equal(first.status, 200);
    ana.cookie = first.headers.get('set-cookie')!.split(';')[0];
    const back = { current: newPassphrase, password: passphrase + '-2', confirm: passphrase + '-2' };
    const missing = await post('/settings/password', back, ana.cookie);
    assert.equal(missing.status, 403);
    assert.match(await missing.text(), /Código inválido/);
    assert.equal((await post('/settings/password', { ...back, code: '000000' }, ana.cookie)).status, 403);
    const second = await post('/settings/password', { ...back, code: await code(ana.id) }, ana.cookie);
    assert.equal(second.status, 200);
    ana.cookie = second.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await login(post, ana.email, passphrase + '-2')).status, 303);
    for (let i = 0; i < 5; i++) await post('/settings/password', { current: passphrase + '-2', password: newPassphrase, confirm: newPassphrase, code: '00000' + i }, ana.cookie);
    assert.equal((await post('/settings/password', { current: passphrase + '-2', password: newPassphrase, confirm: newPassphrase, code: await code(ana.id) }, ana.cookie)).status, 429);
  } finally { await close(); }
});

test('exportar dados com 2FA ativa exige também o código', { timeout: 60000 }, async () => {
  const { db, post, get, register, code, enable, close } = await setup();
  try {
    const ana = await register('Ana');
    assert.doesNotMatch(await (await get('/settings', ana.cookie)).text(), /action="\/settings\/export"[^]*name="code"[^]*Baixar meus dados/);
    await enable(ana);
    assert.match(await (await get('/settings', ana.cookie)).text(), /action="\/settings\/export"[\s\S]*name="code"[\s\S]*Baixar meus dados/);
    const denied = await post('/settings/export', { password: passphrase }, ana.cookie);
    assert.equal(denied.status, 403);
    assert.match(await denied.text(), /Código inválido ou já usado/);
    assert.equal((await post('/settings/export', { password: passphrase, code: '000000' }, ana.cookie)).status, 403);
    assert.equal((await db.query("SELECT 1 FROM account_code_miss WHERE kind='code'")).rows.length, 2);
    const ok = await post('/settings/export', { password: passphrase, code: await code(ana.id) }, ana.cookie);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-type')!, /application\/json/);
    await ok.text();
    assert.equal((await db.query("SELECT 1 FROM account_code_miss WHERE kind='code'")).rows.length, 0);
  } finally { await close(); }
});

test('limite de senhas erradas fica no banco: vale entre servidores e é separado do limite de códigos', { timeout: 60000 }, async () => {
  const { db, post, register, close } = await setup();
  try {
    const ana = await register('Ana');
    for (let i = 0; i < 5; i++) assert.equal((await post('/settings/export', { password: 'errada-' + i }, ana.cookie)).status, 403);
    assert.equal((await db.query("SELECT 1 FROM account_code_miss WHERE kind='password'")).rows.length, 5);
    assert.equal((await db.query("SELECT 1 FROM account_code_miss WHERE kind='code'")).rows.length, 0);
    // Outro processo (outro servidor sobre o mesmo banco) enxerga o bloqueio.
    const other = createTalkByteServer(db);
    other.listen(0, '127.0.0.1');
    await once(other, 'listening');
    const address = other.address();
    assert(address && typeof address !== 'string');
    const origin = `http://127.0.0.1:${address.port}`;
    const blocked = await fetch(origin + '/settings/export', { method: 'POST', body: new URLSearchParams({ password: passphrase }), redirect: 'manual',
      headers: { Origin: origin, Cookie: ana.cookie, 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(blocked.status, 429);
    other.closeAllConnections(); other.close();
    // Passados 16 min a senha certa volta a valer e zera o contador.
    await db.query("UPDATE account_code_miss SET at = at - interval '16 minutes'");
    assert.equal((await post('/settings/export', { password: passphrase }, ana.cookie)).status, 200);
    assert.equal((await db.query("SELECT 1 FROM account_code_miss WHERE kind='password'")).rows.length, 0);
  } finally { await close(); }
});
