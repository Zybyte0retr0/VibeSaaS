import { once } from 'node:events';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { createSession } from '../apps/web/src/auth.ts';
import { getMine, holderRead, listMine, openRequest, withdrawRequest, openPublicRequest, trackPublic } from '../apps/web/src/privacy.ts';
import { getIncident, openIncident, listIncidents, incidentCounts, addNote, exportIncident } from '../apps/web/src/incidents.ts';
import { sendChannelMessage } from '../apps/web/src/messages.ts';
import { sendChannelReply, readChannelThread } from '../apps/web/src/threads.ts';
import { startDirect, sendDirect, readDirect, listDirect } from '../apps/web/src/direct.ts';
import { searchMessages } from '../apps/web/src/message-search.ts';
import { restrictRows, scopedRead } from '../apps/web/src/row-security.ts';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { openPostgres } from '../apps/web/src/postgres.ts';

const socket = process.env.TALKBYTE_RLS_TEST_SOCKET;
test('PostgreSQL descartável: RLS do titular, eventos, concorrência e rollback', { skip: !socket }, async t => {
  delete process.env.TALKBYTE_HOLDER_RLS;
  delete process.env.TALKBYTE_SCOPED_RLS;
  const db = await openPostgres(socket!, 'holder_test', 'fixture_owner');
  t.after(() => db.close());
  const { rows: users } = await db.query<{ id: string }>(`INSERT INTO account(name,email,password)
    VALUES ('A','a@example.test','fixture'),('B','b@example.test','fixture') RETURNING id`);
  for (const [index, user] of users.entries()) {
    await db.query(`WITH created AS (INSERT INTO privacy_request(protocol,account_id,channel,kind)
      VALUES ($1,$2,'account','access') RETURNING id)
      INSERT INTO privacy_request_event(request_id,actor_role,action) SELECT id,'holder','opened' FROM created`,
    ['LGPD-2026-0000000' + index, user.id]);
  }
  await db.exec(await readFile('scripts/setup/privacy-reader.sql', 'utf8'));
  process.env.TALKBYTE_HOLDER_RLS = '1';
  const [a,b] = users;
  assert.equal((await listMine(db, a.id)).length, 1);
  assert.equal((await getMine(db, a.id, 'LGPD-2026-00000000'))?.events.length, 1);
  assert.equal(await getMine(db, b.id, 'LGPD-2026-00000000'), undefined);
  await Promise.all(Array.from({ length: 8 }, (_, i) => {
    const account = users[i % 2].id;
    return holderRead(db, account, async tx => {
      assert.deepEqual((await tx.query('SELECT account_id FROM privacy_request')).rows, [{ account_id: account }]);
      assert.equal((await tx.query('SELECT id FROM privacy_request_event')).rows.length, 1);
    });
  }));
  await assert.rejects(holderRead(db, a.id, tx => tx.query("UPDATE privacy_request SET detail='x'")), /permission denied/);
  await db.transaction(async tx => {
    await tx.exec('SET LOCAL ROLE talkbyte_holder');
    assert.deepEqual((await tx.query('SELECT id FROM privacy_request')).rows, []);
    assert.deepEqual((await tx.query('SELECT id FROM privacy_request_event')).rows, []);
  });
  assert.equal((await db.query('SELECT id FROM privacy_request')).rows.length, 2);

  // Instalação incremental sobre dados e políticas da prévia anterior.
  const { rows: [c] } = await db.query<{ id: string }>("INSERT INTO account(name,email,password) VALUES ('C','c@example.test','fixture') RETURNING id");
  const { rows: [one,two] } = await db.query<{ id: string }>("INSERT INTO workspace(owner_id,name) VALUES ($1,'Um'),($2,'Dois') RETURNING id", [a.id,b.id]);
  const { rows: [first,second] } = await db.query<{ id: string }>("INSERT INTO channel(workspace_id,name) VALUES ($1,'geral'),($2,'geral') RETURNING id", [one.id,two.id]);
  await db.query("INSERT INTO organization(workspace_id) VALUES ($1),($2)", [one.id,two.id]);
  await db.query("INSERT INTO membership(workspace_id,account_id,role) VALUES ($1,$2,'member'), ($1,$3,'guest')", [one.id,c.id,b.id]);
  const ta = await createSession(db, a.id);
  const tb = await createSession(db, b.id);
  const tc = await createSession(db, c.id);
  assert(await sendChannelMessage(db, two.id, b.id, tb, second.id, 'mensagem de outro workspace'));
  process.env.TALKBYTE_SCOPED_RLS = '1';
  await assert.rejects(openPostgres(socket!, 'holder_test', 'fixture_owner'), /talkbyte_request/);
  await db.exec(await readFile('scripts/setup/scoped-rls.sql', 'utf8'));
  delete process.env.TALKBYTE_HOLDER_RLS;
  t.after(() => { delete process.env.TALKBYTE_SCOPED_RLS; });

  await t.test('titular só abre e cancela em nome próprio, canal público permanece separado', async () => {
    const protocol = await openRequest(db, a.id, ta, { kind: 'access', scope: 'workspace', workspace: one.id, detail: 'Dados da conta' });
    assert.equal(await withdrawRequest(db, b.id, tb, protocol), false);
    assert.equal(await withdrawRequest(db, a.id, ta, protocol), true);
    assert.equal((await getMine(db, a.id, protocol))?.events.length, 2);
    const external = await openPublicRequest(db, { kind: 'access', detail: 'Dados externos', contact: '' });
    assert(await trackPublic(db, external.protocol, external.code));
    assert.equal(await getMine(db, a.id, external.protocol), undefined);
    await assert.rejects(db.transaction(async tx => {
      await restrictRows(db, tx, 'request', b.id, one.id);
      await tx.query("INSERT INTO privacy_request(protocol,account_id,channel,kind) VALUES ('LGPD-2026-00000002',$1,'account','access')", [a.id]);
    }), { code: '42501' });
  });

  await t.test('incidentes e eventos ficam com o controlador mesmo sem filtros na consulta', async () => {
    const input = { title: 'Acesso indevido', summary: 'Relato de incidente sintético', category: 'unauthorized_access', severity: 'medium' };
    const scope = { workspace: one.id };
    const code = await openIncident(db, a.id, ta, input, {}, scope);
    await openIncident(db, b.id, tb, input, {}, { workspace: two.id });
    await addNote(db, a.id, ta, code, { note: 'Conferência interna' }, scope);
    assert.equal((await listIncidents(db, a.id, 'all', scope)).length, 1);
    assert.equal((await incidentCounts(db, a.id, scope))?.open, 1);
    assert.equal((await getIncident(db, a.id, code, scope))?.events.length, 2);
    assert(await exportIncident(db, a.id, ta, code, scope));
    await assert.rejects(getIncident(db, c.id, code, scope));
    await scopedRead(db, 'controller', b.id, two.id, async tx => {
      assert.equal((await tx.query('SELECT id FROM incident_event')).rows.length, 1);
      assert.equal((await tx.query("UPDATE incident SET severity='high' WHERE code=$1", [code])).affectedRows, 0);
    });
    await scopedRead(db, 'controller', c.id, one.id, async tx => {
      assert.deepEqual((await tx.query('SELECT id FROM incident')).rows, []);
    });
  });

  await t.test('mensagens, respostas e conversas respeitam participação e revogação', async () => {
    await db.query("UPDATE account SET username='colega' WHERE id=$1", [c.id]);
    assert(await sendChannelMessage(db, one.id, a.id, ta, first.id, 'mensagem inicial @colega'));
    assert.equal((await db.query('SELECT id FROM mention WHERE account_id=$1', [c.id])).rows.length, 1);
    const { rows: [root] } = await db.query<{ id: string }>('SELECT id FROM message WHERE channel_id=$1', [first.id]);
    assert(await sendChannelReply(db, one.id, c.id, tc, first.id, root.id, 'mensagem resposta'));
    assert.equal((await readChannelThread(db, one.id, a.id, first.id, root.id, null))?.replies.length, 1);
    const dm = await startDirect(db, one.id, a.id, ta, c.id);
    assert(dm);
    assert(await sendDirect(db, one.id, a.id, ta, dm, 'mensagem direta'));
    assert.equal((await listDirect(db, one.id, c.id, '')).conversations.length, 1);
    assert.equal((await readDirect(db, one.id, c.id, dm, null))?.messages.length, 1);
    assert.equal((await searchMessages(db, one.id, a.id, 'mensagem', 'all')).hits.length, 3);
    const all = (actor: string, workspace: string) => scopedRead(db, 'chat', actor, workspace, async tx =>
      (await tx.query('SELECT body FROM message UNION ALL SELECT body FROM direct_message UNION ALL SELECT body FROM channel_reply')).rows);
    assert.equal((await all(b.id, one.id)).length, 2);
    await db.transaction(async tx => {
      await tx.exec('SET LOCAL ROLE talkbyte_chat');
      assert.deepEqual((await tx.query('SELECT body FROM message UNION ALL SELECT body FROM direct_message')).rows, []);
    });
    await assert.rejects(scopedRead(db, 'chat', b.id, one.id, tx =>
      tx.query("INSERT INTO message(channel_id,author_id,body) VALUES ($1,$2,'guest')", [first.id,b.id])), { code: '42501' });
    await assert.rejects(scopedRead(db, 'chat', c.id, one.id, tx =>
      tx.query("INSERT INTO direct_message(conversation_id,author_id,body) VALUES ($1,$2,'outro autor')", [dm,a.id])), { code: '42501' });
    await assert.rejects(scopedRead(db, 'chat', a.id, one.id, async tx => {
      await tx.query("INSERT INTO message(channel_id,author_id,body) VALUES ($1,$2,'rollback')", [first.id,a.id]);
      throw new Error('abortar');
    }), /abortar/);
    assert.equal((await all(a.id, one.id)).length, 3);
    await Promise.all(Array.from({ length: 8 }, async (_, index) => {
      if (index % 2) assert(await sendChannelMessage(db, two.id, b.id, tb, second.id, 'concorrente'));
      else assert.equal((await all(c.id, one.id)).length, 3);
    }));
    const server = createTalkByteServer(db);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      assert(address && typeof address !== 'string');
      const response = await fetch('http://127.0.0.1:' + address.port + '/?workspace=' + one.id, { headers: { cookie: 'tb_session=' + ta } });
      assert.equal(response.status, 200);
      const page = await response.text();
      assert.match(page, /mensagem inicial/);
      assert.doesNotMatch(page, /mensagem de outro workspace|concorrente/);
    } finally { server.close(); }
    await assert.rejects(scopedRead(db, 'chat', a.id, one.id, tx =>
      tx.query("INSERT INTO message(channel_id,author_id,body) VALUES ($1,$2,'fora')", [second.id,a.id])), { code: '42501' });
    await db.query("UPDATE membership SET expires_at=now()-interval '1 second' WHERE account_id=$1", [b.id]);
    assert.deepEqual(await all(b.id, one.id), []);
    await assert.rejects(openRequest(db, b.id, tb, {
      kind: 'access', scope: 'workspace', workspace: one.id, detail: 'Vínculo vencido'
    }), /Workspace indisponível/);
    await db.query('DELETE FROM membership WHERE account_id=$1', [c.id]);
    assert.deepEqual(await all(c.id, one.id), []);
    assert.equal(await sendDirect(db, one.id, a.id, ta, dm, 'bloqueada'), false);
    assert.equal((await all(a.id, one.id)).length, 2);
    assert.equal((await all(b.id, two.id)).length, 5);
    await db.exec('ALTER TABLE direct_message DISABLE ROW LEVEL SECURITY');
    await assert.rejects(all(a.id, one.id), /Políticas de isolamento indisponíveis/);
    await assert.rejects(openPostgres(socket!, 'holder_test', 'fixture_owner'), /Políticas de isolamento indisponíveis/);
    await db.exec('ALTER TABLE direct_message ENABLE ROW LEVEL SECURITY');
    const reopened = await openPostgres(socket!, 'holder_test', 'fixture_owner');
    try {
      assert.equal((await listMine(reopened, b.id)).length, 1);
    } finally { await reopened.close(); }
  });
});
