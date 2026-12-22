import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { Limiter, exportChunks, exportLabels, exportSections } from '../apps/web/src/account-data.ts';
import { hashToken } from '../apps/web/src/auth.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { sendDirect, startDirect } from '../apps/web/src/direct.ts';
import { sendChannelMessage } from '../apps/web/src/messages.ts';
import { eraseDueAccount } from '../apps/web/src/account-data.ts';
import { randomBytes } from 'node:crypto';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Agenda com vencimento no passado e executa a exclusão (o que a varredura faz quando o prazo acaba).
async function eraseNow(db: Awaited<ReturnType<typeof openDatabase>>, account: string) {
  await db.query("UPDATE account SET deletion_requested_at = clock_timestamp() - interval '8 days', deletion_due_at = clock_timestamp() - interval '1 second' WHERE id=$1", [account]);
  return eraseDueAccount(db, account);
}

// Contas e dados sintéticos. Exportação e exclusão de conta pelas rotas /settings/export e /settings/delete.
const passphrase = 'test-only-passphrase';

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
    const { rows: [row] } = await db.query<{ id: string; username: string; ws: string; channel: string }>(`
      SELECT a.id, a.username, w.id AS ws, (SELECT id FROM channel WHERE workspace_id=w.id AND name='geral') AS channel
      FROM account a JOIN workspace w ON w.owner_id=a.id WHERE a.email=$1`, [email]);
    return { cookie, email, token: cookie.split('=')[1], ...row };
  }
  const close = async () => { server.closeAllConnections(); server.close(); await db.close(); };
  return { db, origin, post, get, register, close };
}

test('exportação: exige sessão, origem e senha; limita a 3 por hora; JSON anexo sem segredos nem dados de terceiros', { timeout: 120000 }, async () => {
  const { db, origin, post, get, register, close } = await setup();
  try {
    const ana = await register('Ana');
    const beto = await register('Beto');
    await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member'),($3,$4,'member')", [ana.ws, beto.id, beto.ws, ana.id]);
    // Ana: mensagem de canal (no seu e no do Beto), resposta de thread, DM, comunidade, post, comentário, seguir, bloquear, dispositivo, skill, feed.
    const { rows: [mine] } = await db.query<{ id: string }>("INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'minha fala <b>') RETURNING id::text", [ana.channel, ana.id]);
    await db.query("INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'segredo-do-beto-no-canal')", [ana.channel, beto.id]);
    await db.query("INSERT INTO channel_reply (parent_id, author_id, body) VALUES ($1,$2,'minha resposta')", [mine.id, ana.id]);
    const { rows: [conv] } = await db.query<{ id: string }>(`INSERT INTO direct_conversation (workspace_id, first_id, second_id)
      VALUES ($1, LEAST($2::uuid,$3::uuid), GREATEST($2::uuid,$3::uuid)) RETURNING id`, [ana.ws, ana.id, beto.id]);
    await db.query("INSERT INTO direct_message (conversation_id, author_id, body) VALUES ($1,$2,'minha dm'),($1,$3,'dm-secreta-do-beto')", [conv.id, ana.id, beto.id]);
    const { rows: [community] } = await db.query<{ id: string }>(`INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id)
      VALUES ('geral-test','Dev com SI','','t','l','p','public',$1) RETURNING id`, [beto.id]);
    const { rows: [room] } = await db.query<{ id: string }>("INSERT INTO community_room (community_id, name, position) VALUES ($1,'geral',1) RETURNING id", [community.id]);
    await db.query("INSERT INTO community_member (community_id, account_id, state) VALUES ($1,$2,'active'),($1,$3,'active')", [community.id, beto.id, ana.id]);
    await db.query("INSERT INTO community_message (community_id, room_id, author_id, body) VALUES ($1,$2,$3,'minha na comunidade'),($1,$2,$4,'comunidade-secreta-do-beto')", [community.id, room.id, ana.id, beto.id]);
    const { rows: [bpost] } = await db.query<{ id: string }>("INSERT INTO post (author_id, topic, body) VALUES ($1,'ia','post-do-beto') RETURNING id::text", [beto.id]);
    await db.query("INSERT INTO post (author_id, topic, body) VALUES ($1,'ia','meu post')", [ana.id]);
    await db.query("INSERT INTO post_comment (post_id, author_id, body) VALUES ($1,$2,'meu comentário')", [bpost.id, ana.id]);
    await db.query('INSERT INTO account_follow (follower_id, followed_id) VALUES ($1,$2),($2,$1)', [ana.id, beto.id]);
    await db.query("INSERT INTO dev_profile (account_id, headline, bio, languages) VALUES ($1,'Dev','bio',ARRAY['rust'])", [ana.id]);
    await db.query("INSERT INTO profile_notice (target_id, decision, reason, bio_before) VALUES ($1,'clear','spam','bio apagada da Ana')", [ana.id]);
    await db.query("INSERT INTO device (workspace_id, name, token_hash) VALUES ($1,'Notebook','deadbeef-token-hash-do-dispositivo')", [ana.ws]);
    await db.query("INSERT INTO feed_source (account_id, name, category) VALUES ($1,'Fonte','ia')", [ana.id]);
    // Volume: força mais de uma página (500) na seção de mensagens de canal.
    await db.query("INSERT INTO message (channel_id, author_id, body) SELECT $1, $2, 'lote ' || g FROM generate_series(1,1200) g", [ana.channel, ana.id]);

    const form = { password: passphrase };
    assert.equal((await post('/settings/export', form)).status, 401);
    assert.equal((await post('/settings/export', form, ana.cookie, 'http://evil.test')).status, 403);
    assert.equal((await get('/settings/export', ana.cookie)).status, 404);
    for (const body of [{ x: '' }, { password: '' }, { password: 'senha-errada-123' }] as Record<string, string>[]) {
      const denied = await post('/settings/export', body, ana.cookie);
      assert.equal(denied.status, 403);
      assert.match(await denied.text(), /Senha incorreta/);
    }
    // Senha de outra conta não vale.
    assert.equal((await post('/settings/export', { password: 'outra' }, ana.cookie)).status, 403);

    const ok = await post('/settings/export', form, ana.cookie);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-type')!, /^application\/json/);
    assert.match(ok.headers.get('content-disposition')!, /^attachment; filename="talkbyte-meus-dados\.json"$/);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    const text = await ok.text();
    type Row = Record<string, string>;
    const data = JSON.parse(text) as Record<string, Row[] & Row>;
    assert.equal(data.format, 'talkbyte-export-1');
    for (const section of exportSections) assert(Array.isArray(data[section]), section);
    assert.equal(data.account.id, ana.id);
    assert.equal(data.account.email, ana.email);
    assert.equal(data.dev_profile.headline, 'Dev');
    assert.equal(data.channel_messages.length, 1201);
    assert.equal(new Set(data.channel_messages.map((row: Row) => row.id)).size, 1201, 'sem repetição entre páginas');
    assert(data.channel_messages.some((row: Row) => row.body === 'minha fala <b>' && row.channel === 'geral'));
    assert.equal(data.thread_replies[0].body, 'minha resposta');
    assert.deepEqual(data.direct_messages.map((row: Row) => [row.body, row.with_name]), [['minha dm', 'Beto']]);
    assert.equal(data.community_messages[0].body, 'minha na comunidade');
    assert.equal(data.posts[0].body, 'meu post');
    assert.equal(data.comments[0].body, 'meu comentário');
    assert.deepEqual(data.following.map((row: Row) => row.name), ['Beto']);
    assert.deepEqual(data.followers.map((row: Row) => row.username), [beto.username]);
    assert.equal(data.devices[0].name, 'Notebook');
    assert.equal(data.feed_sources[0].name, 'Fonte');
    assert.equal(data.sessions.length, 1);
    assert.deepEqual(Object.keys(data.sessions[0]), ['expires_at', 'created_at', 'last_seen_at', 'device_label']);
    assert.equal(data.workspaces.length, 2);

    // Nada de segredos nem de terceiros.
    const { rows: hashes } = await db.query<{ value: string }>(`
      SELECT token_hash AS value FROM session UNION SELECT token_hash FROM device UNION SELECT password FROM account`);
    for (const { value } of hashes) assert(!text.includes(value), 'hash vazou');
    for (const secret of [ana.token, beto.token, 'segredo-do-beto-no-canal', 'dm-secreta-do-beto', 'comunidade-secreta-do-beto', 'post-do-beto',
      beto.email, 'deadbeef-token-hash', beto.id]) assert(!text.includes(secret), secret);
    assert.doesNotMatch(text, /[0-9a-f]{32}:[0-9a-f]{128}/);
    assert.doesNotMatch(text, /"(password|token|token_hash|secret|cookie)"/i);

    // Limite: 3 por hora e por conta; a outra conta não é afetada.
    assert.equal((await post('/settings/export', form, ana.cookie)).status, 200);
    assert.equal((await post('/settings/export', form, ana.cookie)).status, 200);
    const limited = await post('/settings/export', form, ana.cookie);
    assert.equal(limited.status, 429);
    assert.equal((await post('/settings/export', form, beto.cookie)).status, 200);
    // Erros de senha repetidos bloqueiam a conta por um tempo (sem custo de scrypt a mais).
    for (let i = 0; i < 5; i++) assert.equal((await post('/settings/export', { password: 'errada' + i }, beto.cookie)).status, 403);
    assert.equal((await post('/settings/export', form, beto.cookie)).status, 429);
    void origin;
  } finally { await close(); }
});

test('exportChunks pagina sem acumular e cada chunk é pequeno', { timeout: 60000 }, async () => {
  const { db, register, close } = await setup();
  try {
    const ana = await register('Ana');
    await db.query("INSERT INTO message (channel_id, author_id, body) SELECT $1, $2, repeat('x', 100) FROM generate_series(1,2500)", [ana.channel, ana.id]);
    let biggest = 0;
    let total = '';
    for await (const chunk of exportChunks(db, ana.id)) { biggest = Math.max(biggest, chunk.length); total += chunk; }
    assert.equal(JSON.parse(total).channel_messages.length, 2500);
    assert(biggest < 200_000, `chunk de ${biggest}`);
  } finally { await close(); }
});

test('toda parte da exportação tem nome em português na tela (nunca o identificador interno)', () => {
  assert.deepEqual(exportSections.filter(name => !exportLabels[name]), []);
});

test('Limiter: janela deslizante por chave', () => {
  const limiter = new Limiter(2, 1000);
  assert(limiter.take('a', 0) && limiter.take('a', 10));
  assert(!limiter.take('a', 20) && limiter.blocked('a', 20));
  assert(limiter.take('b', 20));
  assert(limiter.take('a', 1011));
});

test('exclusão: confirmação, dono único bloqueado e anonimização coerente para os outros', { timeout: 120000 }, async () => {
  const { db, origin, post, get, register, close } = await setup();
  try {
    const ana = await register('Ana');
    const beto = await register('Beto');
    const caio = await register('Caio');
    // Ana é dona do seu workspace com Caio dentro; membro do workspace do Beto e da comunidade dele.
    await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member'),($3,$4,'member')", [ana.ws, caio.id, beto.ws, ana.id]);
    await db.query("INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'fala da Ana no canal do Beto'),($1,$3,'resposta do Beto')", [beto.channel, ana.id, beto.id]);
    const { rows: [root] } = await db.query<{ id: string }>("SELECT id::text FROM message WHERE channel_id=$1 AND author_id=$2", [beto.channel, beto.id]);
    await db.query("INSERT INTO channel_reply (parent_id, author_id, body) VALUES ($1,$2,'thread da Ana')", [root.id, ana.id]);
    const { rows: [conv] } = await db.query<{ id: string }>(`INSERT INTO direct_conversation (workspace_id, first_id, second_id)
      VALUES ($1, LEAST($2::uuid,$3::uuid), GREATEST($2::uuid,$3::uuid)) RETURNING id`, [beto.ws, ana.id, beto.id]);
    await db.query("INSERT INTO direct_message (conversation_id, author_id, body) VALUES ($1,$2,'dm da Ana'),($1,$3,'dm do Beto')", [conv.id, ana.id, beto.id]);
    const { rows: [community] } = await db.query<{ id: string }>(`INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id)
      VALUES ('geral-test','Dev com SI','','t','l','p','public',$1) RETURNING id`, [beto.id]);
    const { rows: [room] } = await db.query<{ id: string }>("INSERT INTO community_room (community_id, name, position) VALUES ($1,'geral',1) RETURNING id", [community.id]);
    await db.query("INSERT INTO community_member (community_id, account_id, state) VALUES ($1,$2,'active'),($1,$3,'active')", [community.id, beto.id, ana.id]);
    await db.query("INSERT INTO community_message (community_id, room_id, author_id, body) VALUES ($1,$2,$3,'comunidade da Ana')", [community.id, room.id, ana.id]);
    await db.query("INSERT INTO post (author_id, topic, body) VALUES ($1,'ia','post da Ana')", [ana.id]);
    const { rows: [bpost] } = await db.query<{ id: string }>("INSERT INTO post (author_id, topic, body) VALUES ($1,'ia','post do Beto') RETURNING id::text", [beto.id]);
    await db.query("INSERT INTO post_comment (post_id, author_id, body) VALUES ($1,$2,'comentário da Ana')", [bpost.id, ana.id]);
    await db.query('INSERT INTO account_follow (follower_id, followed_id) VALUES ($1,$2),($2,$1)', [ana.id, beto.id]);
    await db.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1,$2)', [ana.id, caio.id]);
    await db.query("INSERT INTO dev_profile (account_id, headline, bio, languages) VALUES ($1,'Dev','bio',ARRAY['rust'])", [ana.id]);
    await db.query("INSERT INTO profile_report (reporter_id, target_id, reason, bio_seen) VALUES ($1,$2,'spam','x'),($2,$1,'spam','bio da Ana')", [beto.id, ana.id]);
    await db.query("INSERT INTO device (workspace_id, name, token_hash) VALUES ($1,'Notebook','hash-do-dispositivo')", [ana.ws]);
    await db.query("INSERT INTO feed_source (account_id, name, category) VALUES ($1,'Fonte','ia')", [ana.id]);
    const { rows: [skill] } = await db.query<{ id: string }>(`INSERT INTO skill (owner_id, slug, description, license, targets, visibility)
      VALUES ($1,'minha-skill','d','MIT',ARRAY['claude'],'private') RETURNING id`, [ana.id]);
    void skill;
    // Segunda sessão da Ana (outro aparelho).
    const secondToken = randomBytes(32).toString('base64url');
    await db.query('INSERT INTO session (token_hash, account_id) VALUES ($1,$2)', [hashToken(secondToken), ana.id]);
    const before = (await db.query<{ username: string; public_code: string; email: string }>('SELECT username, public_code, email FROM account WHERE id=$1', [ana.id])).rows[0];

    const del = (fields: Record<string, string>, cookie = ana.cookie) => post('/settings/deletion/request', fields, cookie);
    const second = 'tb_session=' + secondToken;
    // Rota antiga de exclusão imediata não existe mais.
    assert.equal((await post('/settings/delete', { password: passphrase, username: ana.username }, ana.cookie)).status, 404);
    assert.equal((await del({ password: passphrase, username: ana.username }, '')).status, 401);
    assert.equal((await post('/settings/deletion/request', { password: passphrase, username: ana.username }, ana.cookie, 'http://evil.test')).status, 403);
    const wrongPassword = await del({ password: 'senha-errada-123', username: ana.username });
    assert.equal(wrongPassword.status, 403);
    assert.match(await wrongPassword.text(), /Senha incorreta/);
    const wrongName = await del({ password: passphrase, username: 'outro-nome' });
    assert.equal(wrongName.status, 400);
    assert.match(await wrongName.text(), /não confere/);
    assert.equal((await db.query('SELECT 1 FROM account WHERE id=$1 AND deletion_due_at IS NULL', [ana.id])).rows.length, 1);
    // Pedido: nada é apagado, a data fica 7 dias à frente e as outras sessões continuam valendo (para ver o aviso).
    const scheduled = await del({ password: passphrase, username: ana.username.toUpperCase() });
    assert.equal(scheduled.status, 303);
    assert.equal(scheduled.headers.get('location'), '/settings#delete');
    const { rows: [due] } = await db.query<{ days: number; email: string }>(
      "SELECT round(extract(epoch FROM deletion_due_at - deletion_requested_at) / 86400)::int AS days, email FROM account WHERE id=$1", [ana.id]);
    assert.equal(due.days, 7);
    assert.equal(due.email, before.email);
    assert.equal((await db.query('SELECT 1 FROM session WHERE account_id=$1', [ana.id])).rows.length, 2);
    assert.equal((await get('/settings', ana.cookie)).status, 200);
    for (const cookie of [ana.cookie, second]) {
      const text = await (await get('/settings', cookie)).text();
      assert.match(text, /Exclusão agendada para/);
      assert.match(text, /<a href="\/settings#cancel-deletion">Cancelar<\/a>/);
    }
    // Dona de workspace com outro membro: no vencimento NÃO é excluída, segue agendada e o banner mostra o motivo.
    await db.query("UPDATE account SET deletion_due_at = clock_timestamp() - interval '1 second' WHERE id=$1", [ana.id]);
    assert.deepEqual(await eraseDueAccount(db, ana.id), { ok: false, reason: 'workspace', name: 'Workspace de Ana' });
    assert.equal((await db.query('SELECT 1 FROM account WHERE id=$1 AND email=$2 AND removed_at IS NULL', [ana.id, before.email])).rows.length, 1);
    assert.match(await (await get('/dashboard', second)).text(), /não foi executada[\s\S]*Workspace de Ana/);
    assert.match(await (await get('/settings', ana.cookie)).text(), /Remova as pessoas ou cancele/);
    // O mesmo vale para comunidade própria com outros membros.
    await db.query("INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id) VALUES ('da-ana','Comunidade da Ana','','t','l','p','public',$1)", [ana.id]);
    await db.query("INSERT INTO community_member (community_id, account_id, state) SELECT id,$1,'active' FROM community WHERE slug='da-ana'", [ana.id]);
    await db.query("INSERT INTO community_member (community_id, account_id, state) SELECT id,$1,'active' FROM community WHERE slug='da-ana'", [caio.id]);
    await db.query('DELETE FROM membership WHERE workspace_id=$1 AND account_id=$2', [ana.ws, caio.id]);
    await db.query('UPDATE account SET deletion_retry_at = NULL WHERE id=$1', [ana.id]);
    assert.deepEqual(await eraseDueAccount(db, ana.id), { ok: false, reason: 'community', name: 'Comunidade da Ana' });
    assert.match(await (await get('/dashboard', second)).text(), /da comunidade <q>Comunidade da Ana<\/q>/);
    await db.query("DELETE FROM community_member WHERE account_id=$1 AND community_id=(SELECT id FROM community WHERE slug='da-ana')", [caio.id]);

    // Stream ao vivo da Ana no workspace do Beto precisa cair após a exclusão.
    const stream = await fetch(`${origin}/events?channel=${ana.channel}&after=0`, { headers: { Cookie: ana.cookie } });
    assert.equal(stream.status, 200);
    const reader = stream.body!.getReader();
    const closed = (async () => { for (;;) { const { done } = await reader.read(); if (done) return true; } })();

    assert.deepEqual(await eraseDueAccount(db, ana.id), { ok: true });
    assert.equal(await Promise.race([closed, new Promise(resolve => setTimeout(() => resolve(false), 15000))]), true, 'stream não fechou');

    // Login falha (e-mail antigo e senha), sessões (inclusive a segunda) e cookie antigo não valem.
    const login = await post('/login', { email: ana.email, password: passphrase });
    assert.equal(login.status, 401);
    assert.equal((await get('/settings', ana.cookie)).status, 401);
    assert.equal((await db.query('SELECT 1 FROM session WHERE account_id=$1', [ana.id])).rows.length, 0);
    assert.equal(await sendChannelMessage(db, beto.ws, ana.id, ana.token, beto.channel, 'depois de excluída'), false);
    const row = (await db.query<Record<string, string>>('SELECT * FROM account WHERE id=$1', [ana.id])).rows[0];
    assert.equal(row.name, 'Conta removida');
    assert.notEqual(row.username, before.username);
    assert.notEqual(row.public_code, before.public_code);
    assert.doesNotMatch(row.email, /ana/);
    assert.match(row.email, /@talkbyte\.invalid$/);
    assert.equal(row.discoverable, false);
    assert.doesNotMatch(row.password, new RegExp(passphrase));

    // Apagado: workspace próprio e o que depende dele, dispositivos, perfil de dev, follows, bloqueios, feed, skill, DM, sessões.
    for (const [sql, args] of [
      ['SELECT 1 FROM workspace WHERE owner_id=$1', [ana.id]], ['SELECT 1 FROM device WHERE workspace_id=$1', [ana.ws]],
      ['SELECT 1 FROM dev_profile WHERE account_id=$1', [ana.id]], ['SELECT 1 FROM account_follow WHERE follower_id=$1 OR followed_id=$1', [ana.id]],
      ['SELECT 1 FROM account_block WHERE blocker_id=$1', [ana.id]], ['SELECT 1 FROM feed_source WHERE account_id=$1', [ana.id]],
      ['SELECT 1 FROM skill WHERE owner_id=$1', [ana.id]], ['SELECT 1 FROM membership WHERE account_id=$1', [ana.id]],
      ['SELECT 1 FROM community WHERE owner_id=$1', [ana.id]],
      ['SELECT 1 FROM profile_report WHERE reporter_id=$1 OR target_id=$1', [ana.id]],
      ['SELECT 1 FROM profile_notice WHERE target_id=$1', [ana.id]]
    ] as [string, string[]][]) assert.equal((await db.query(sql, args)).rows.length, 0, sql);
    // Conversa direta: continua legível para o Beto, com a autora como "Conta removida", e ele não consegue mais enviar.
    assert.equal((await db.query('SELECT 1 FROM direct_message WHERE conversation_id=$1', [conv.id])).rows.length, 2);
    const dm = await get(`/direct?workspace=${beto.ws}&conversation=${conv.id}`, beto.cookie);
    assert.equal(dm.status, 200);
    const dmHtml = await dm.text();
    assert.match(dmHtml, /dm da Ana/);
    assert.match(dmHtml, /dm do Beto/);
    assert.match(dmHtml, /Conta removida/);
    assert.doesNotMatch(dmHtml, new RegExp(`>Ana<|${before.username}`));
    assert.doesNotMatch(dmHtml, /class="composer"/);
    assert.match(dmHtml, /não é possível responder/i);
    assert.match(await (await get(`/direct?workspace=${beto.ws}`, beto.cookie)).text(), /Conta removida/);
    const reply = await fetch(`${origin}/direct/send?workspace=${beto.ws}`, { method: 'POST', redirect: 'manual',
      body: new URLSearchParams({ conversation: conv.id, body: 'ainda aí?' }),
      headers: { Origin: origin, Cookie: beto.cookie, 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(reply.status, 409);
    assert.match(await reply.text(), /conta foi removida/i);
    assert.equal((await db.query('SELECT 1 FROM direct_message WHERE conversation_id=$1', [conv.id])).rows.length, 2);
    assert.equal(await sendDirect(db, beto.ws, beto.id, beto.token, conv.id, 'x'), false);
    assert.equal(await startDirect(db, beto.ws, beto.id, beto.token, ana.id), undefined);
    // Posts e comentários: texto removido, estrutura mantida.
    const posts = await db.query<{ body: string | null; removed_at: Date | null }>('SELECT body, removed_at FROM post WHERE author_id=$1', [ana.id]);
    assert.deepEqual(posts.rows.map(item => [item.body, item.removed_at !== null]), [[null, true]]);
    assert.deepEqual((await db.query('SELECT body, removed_at IS NOT NULL AS gone FROM post_comment WHERE author_id=$1', [ana.id])).rows, [{ body: null, gone: true }]);

    // O Beto continua vendo a conversa coerente: mensagens, thread e comunidade sob "Conta removida".
    const channel = await (await get(`/?workspace=${beto.ws}&channel=${beto.channel}`, beto.cookie)).text();
    assert.match(channel, /fala da Ana no canal do Beto/);
    assert.match(channel, /Conta removida/);
    assert.doesNotMatch(channel, new RegExp(`>Ana<|${before.username}`));
    assert.deepEqual((await db.query(`SELECT a.name FROM channel_reply r JOIN account a ON a.id=r.author_id WHERE r.body='thread da Ana'`)).rows, [{ name: 'Conta removida' }]);
    assert.deepEqual((await db.query(`SELECT a.name, m.body FROM community_message m JOIN account a ON a.id=m.author_id WHERE m.community_id=$1`, [community.id])).rows,
      [{ name: 'Conta removida', body: 'comunidade da Ana' }]);
    assert.equal((await db.query("SELECT state FROM community_member WHERE account_id=$1", [ana.id])).rows[0].state, 'left');
    const html = await (await get(`/communities/${community.id}`, beto.cookie)).text();
    assert.doesNotMatch(html, new RegExp(before.username));

    // Nome de usuário e e-mail ficam livres na hora (sem quarentena) para um novo cadastro.
    const again = await post('/register', { name: 'Nova Ana', email: before.email, age: '1', password: passphrase, username: before.username });
    assert.equal(again.status, 303);
    assert.equal((await db.query('SELECT 1 FROM account WHERE username=$1', [before.username])).rows.length, 1);
    // Nenhum resíduo do nome antigo na linha removida nem nas tabelas de identidade.
    assert.equal((await db.query('SELECT 1 FROM account WHERE id=$1 AND (username=$2 OR email=$3)', [ana.id, before.username, before.email])).rows.length, 0);
    // Pedir de novo com a sessão antiga: recusada. Executar de novo: nada a fazer.
    assert.equal((await del({ password: passphrase, username: ana.username })).status, 401);
    assert.deepEqual(await eraseDueAccount(db, ana.id), { ok: false, reason: 'skip' });
  } finally { await close(); }
});

test('configurações: formulários de dados e zona de perigo acessíveis, sem script inline', async () => {
  const { register, get, close } = await setup();
  try {
    const ana = await register('Ana');
    const html = await (await get('/settings', ana.cookie)).text();
    assert.match(html, /<form method="post" action="\/settings\/export">[\s\S]*type="password" name="password" autocomplete="current-password" required/);
    assert.match(html, /Baixar meus dados/);
    assert.match(html, /<section class="danger-zone" id="delete" aria-labelledby="delete-title">/);
    assert.match(html, /Agendar a exclusão da minha conta/);
    assert.match(html, /Verificação em duas etapas/);
    assert.match(html, /name="username" autocomplete="off"/);
    assert.match(html, new RegExp(`<code>${ana.username}</code>`));
    assert.doesNotMatch(html, /onclick=|<script>/);
  } finally { await close(); }
});


test('exclusão: DM some só quando as duas pontas foram removidas; leitura do restante usa a visão própria', { timeout: 60000 }, async () => {
  const { db, register, close } = await setup();
  try {
    const dono = await register('Dono');
    const ana = await register('Ana');
    const beto = await register('Beto');
    await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member'),($1,$3,'member')", [dono.ws, ana.id, beto.id]);
    const { rows: [conv] } = await db.query<{ id: string }>(`INSERT INTO direct_conversation (workspace_id, first_id, second_id)
      VALUES ($1, LEAST($2::uuid,$3::uuid), GREATEST($2::uuid,$3::uuid)) RETURNING id`, [dono.ws, ana.id, beto.id]);
    await db.query("INSERT INTO direct_message (conversation_id, author_id, body) VALUES ($1,$2,'oi'),($1,$3,'olá')", [conv.id, ana.id, beto.id]);
    assert.deepEqual(await eraseNow(db, ana.id), { ok: true });
    assert.equal((await db.query('SELECT count(*)::int AS n FROM direct_message WHERE conversation_id=$1', [conv.id])).rows[0].n, 2);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM direct_read_access WHERE id=$1', [conv.id])).rows[0].n, 1);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM direct_access WHERE id=$1', [conv.id])).rows[0].n, 0);
    // Quando a outra ponta também exclui a conta, a conversa (sem ninguém para ler) é apagada.
    assert.deepEqual(await eraseNow(db, beto.id), { ok: true });
    assert.equal((await db.query('SELECT count(*)::int AS n FROM direct_conversation WHERE id=$1', [conv.id])).rows[0].n, 0);
  } finally { await close(); }
});
