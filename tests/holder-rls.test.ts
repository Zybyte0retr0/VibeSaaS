import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import type { ServerResponse } from 'node:http';
import type { Database } from '../apps/web/src/database.ts';
import { liveHub } from '../apps/web/src/live-hub.ts';
import { openStream } from '../apps/web/src/live.ts';
import { EventEmitter, once } from 'node:events';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { createSession } from '../apps/web/src/auth.ts';
import { getMine, holderRead, listMine, openRequest, withdrawRequest, openPublicRequest, trackPublic } from '../apps/web/src/privacy.ts';
import { getIncident, openIncident, listIncidents, incidentCounts, addNote, exportIncident } from '../apps/web/src/incidents.ts';
import { sendChannelMessage } from '../apps/web/src/messages.ts';
import { streamChannelThread, sendChannelReply, readChannelThread } from '../apps/web/src/threads.ts';
import { streamDirect, startDirect, sendDirect, readDirect, listDirect } from '../apps/web/src/direct.ts';
import { searchMessages } from '../apps/web/src/message-search.ts';
import { restrictRows, scopedRead } from '../apps/web/src/row-security.ts';
import { changeMessage } from '../apps/web/src/message-edit.ts';
import { listIntegrations, setAiPolicy, setDevicePermission, getAiPolicy } from '../apps/web/src/integrations.ts';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { openPostgres } from '../apps/web/src/postgres.ts';

class StreamResponse extends EventEmitter {
  destroyed = false;
  writableEnded = false;
  frames = '';
  writeHead() { return this; }
  write(chunk: string) { this.frames += chunk; return true; }
  end(chunk = '') { this.frames += chunk; this.writableEnded = true; this.emit('close'); }
  get response() { return this as unknown as ServerResponse; }
}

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
  await db.exec(await readFile('scripts/setup/scoped-rls-fase8.sql', 'utf8'));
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
    assert.equal((await listIncidents(db, a.id, ta, 'all', scope)).length, 1);
    assert.equal((await incidentCounts(db, a.id, scope))?.open, 1);
    assert.equal((await getIncident(db, a.id, ta, code, scope))?.events.length, 2);
    assert(await exportIncident(db, a.id, ta, code, scope));
    await assert.rejects(getIncident(db, c.id, tc, code, scope));
    await scopedRead(db, 'controller', b.id, two.id, async tx => {
      assert.equal((await tx.query('SELECT id FROM incident_event')).rows.length, 1);
      assert.equal((await tx.query("UPDATE incident SET severity='high' WHERE code=$1", [code])).affectedRows, 0);
    });
    await scopedRead(db, 'controller', c.id, one.id, async tx => {
      assert.deepEqual((await tx.query('SELECT id FROM incident')).rows, []);
    });
  });

  await t.test('reações: o papel de chat conta só o que enxerga e nunca lê quem reagiu', async () => {
    const { rows: [msg] } = await db.query<{ id: string }>("INSERT INTO message(channel_id,author_id,body) VALUES ($1,$2,'alvo de reação') RETURNING id", [first.id, a.id]);
    const { rows: [other] } = await db.query<{ id: string }>("INSERT INTO message(channel_id,author_id,body) VALUES ($1,$2,'alvo alheio') RETURNING id", [second.id, b.id]);
    await db.query("INSERT INTO channel_reaction(message_id,account_id,code) VALUES ($1,$2,'up'),($3,$2,'up')", [msg.id, a.id, other.id]);
    const seen = await scopedRead(db, 'chat', a.id, one.id, async tx => (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM channel_reaction')).rows[0].n, ta);
    assert.equal(seen, 1, 'só a reação de mensagem do próprio workspace');
    await assert.rejects(scopedRead(db, 'chat', a.id, one.id, tx => tx.query('SELECT account_id FROM channel_reaction'), ta), { code: '42501' });
    await assert.rejects(scopedRead(db, 'chat', a.id, one.id, tx => tx.query("INSERT INTO channel_reaction(message_id,account_id,code) VALUES ($1,$2,'heart')", [msg.id, a.id]), ta), { code: '42501' });
    await db.query('DELETE FROM message WHERE id = ANY($1::bigint[])', [[msg.id, other.id]]);
  });

  await t.test('fase 8: edição e exclusão de mensagens rodam sob o papel de chat, só as próprias, só no workspace', async () => {
    await db.query("UPDATE account SET username='colega8' WHERE id=$1", [c.id]);
    assert(await sendChannelMessage(db, one.id, a.id, ta, first.id, 'texto original @colega8'));
    const { rows: [mine] } = await db.query<{ id: string }>("SELECT id FROM message WHERE body LIKE 'texto original%'");
    assert(await sendChannelReply(db, one.id, c.id, tc, first.id, mine.id, 'resposta original'));
    const { rows: [answer] } = await db.query<{ id: string }>("SELECT id FROM channel_reply WHERE body='resposta original'");
    assert.equal((await db.query('SELECT 1 FROM mention WHERE message_id=$1', [mine.id])).rows.length, 1);
    await db.query("INSERT INTO channel_reaction(message_id,account_id,code) VALUES ($1,$2,'up')", [mine.id, c.id]);
    // O papel de chat nunca escreve no que não é seu, nem em colunas fora das concedidas.
    assert.equal((await scopedRead(db, 'chat', c.id, one.id, tx => tx.query("UPDATE message SET body='alheio' WHERE id=$1", [mine.id]), tc)).affectedRows, 0);
    assert.equal((await scopedRead(db, 'chat', a.id, one.id, tx => tx.query("UPDATE message SET body='fora' WHERE id=(SELECT id FROM message WHERE channel_id=$1 LIMIT 1)", [second.id]), ta)).affectedRows, 0);
    await assert.rejects(scopedRead(db, 'chat', a.id, one.id, tx => tx.query("UPDATE message SET author_id=$2 WHERE id=$1", [mine.id, c.id]), ta), { code: '42501' });
    await assert.rejects(scopedRead(db, 'chat', a.id, one.id, tx => tx.query('DELETE FROM message WHERE id=$1', [mine.id]), ta), { code: '42501' });
    await assert.rejects(scopedRead(db, 'chat', a.id, one.id, tx => tx.query('DELETE FROM deletion_ledger'), ta), { code: '42501' });
    // Fluxo real: o autor edita (menção sai), o outro não consegue, o autor apaga (gatilhos do registro e das reações seguem funcionando).
    assert.deepEqual(await changeMessage(db, one.id, a.id, ta, 'channel', mine.id, 'texto editado sem menção'), { channel: first.id });
    assert.equal((await db.query('SELECT 1 FROM mention WHERE message_id=$1', [mine.id])).rows.length, 0);
    assert.equal((await db.query<{ body: string }>('SELECT body FROM message WHERE id=$1', [mine.id])).rows[0].body, 'texto editado sem menção');
    assert.equal(await changeMessage(db, one.id, c.id, tc, 'channel', mine.id, 'sequestro'), undefined);
    assert.equal(await changeMessage(db, two.id, a.id, ta, 'channel', mine.id, 'outro workspace'), undefined);
    assert.deepEqual(await changeMessage(db, one.id, c.id, tc, 'thread', answer.id, 'resposta editada'), { channel: first.id, parent: mine.id });
    assert.deepEqual(await changeMessage(db, one.id, c.id, tc, 'thread', answer.id, null), { channel: first.id, parent: mine.id });
    assert.deepEqual(await changeMessage(db, one.id, a.id, ta, 'channel', mine.id, null), { channel: first.id });
    const { rows: [gone] } = await db.query<{ deleted_at: Date | null; body: string }>('SELECT deleted_at, body FROM message WHERE id=$1', [mine.id]);
    assert(gone.deleted_at && gone.body === '.');
    assert.equal((await db.query('SELECT 1 FROM deletion_ledger WHERE kind=$1 AND ref=$2', ['channel_message', mine.id])).rows.length, 1, 'registro de exclusões gravado pelo gatilho');
    assert.equal((await db.query('SELECT 1 FROM channel_reaction WHERE message_id=$1', [mine.id])).rows.length, 0, 'reações apagadas pelo gatilho');
    await db.query('DELETE FROM channel_reply WHERE id=$1', [answer.id]);
    await db.query('DELETE FROM message WHERE id=$1', [mine.id]);
  });

  await t.test('fase 8: permissões de dispositivo e política de IA só da conta dona, sob o papel de integração', async () => {
    const { rows: [mineDevice] } = await db.query<{ id: string }>("INSERT INTO device(workspace_id,name,token_hash) VALUES ($1,'NB-A',repeat('a',64)) RETURNING id", [one.id]);
    const audit = { action: 'integration.permission' } as const;
    assert.deepEqual(await setDevicePermission(db, a.id, ta, mineDevice.id, { allowDiagnostic: false, allowGenerate: true, models: ['llama3'] }, audit), { ok: true });
    assert.deepEqual(await setDevicePermission(db, b.id, tb, mineDevice.id, { allowDiagnostic: true, allowGenerate: true, models: null }, audit), { ok: false, reason: 'denied' });
    assert.equal((await listIntegrations(db, a.id)).find(item => item.id === mineDevice.id)?.permission.allowDiagnostic, false);
    assert.equal((await listIntegrations(db, b.id)).length, 0);
    const rows = (actor: string) => scopedRead(db, 'integration', actor, undefined, async tx => (await tx.query('SELECT device_id FROM device_permission')).rows);
    assert.equal((await rows(a.id)).length, 1);
    assert.deepEqual(await rows(b.id), [], 'a outra conta não enxerga a linha');
    await assert.rejects(scopedRead(db, 'integration', b.id, undefined, tx => tx.query('INSERT INTO device_permission(device_id) VALUES ($1)', [mineDevice.id])), { code: '42501' });
    assert.equal((await scopedRead(db, 'integration', b.id, undefined, tx => tx.query('UPDATE device_permission SET paused_at=now()'))).affectedRows, 0);
    await assert.rejects(scopedRead(db, 'integration', a.id, undefined, tx => tx.query('SELECT name FROM device')), { code: '42501' });
    assert.equal((await db.query<{ ok: boolean }>("SELECT talkbyte_device_allows($1,'generate','llama3') AS ok", [mineDevice.id])).rows[0].ok, true);
    assert.equal((await db.query<{ ok: boolean }>("SELECT talkbyte_device_allows($1,'diagnostic',NULL) AS ok", [mineDevice.id])).rows[0].ok, false);
    // Política de IA do workspace.
    assert.deepEqual(await setAiPolicy(db, a.id, ta, one.id, { enabled: false, providers: null, models: null }, { action: 'workspace.ai_policy' }), { ok: true });
    assert.deepEqual(await setAiPolicy(db, c.id, tc, one.id, { enabled: true, providers: null, models: null }, { action: 'workspace.ai_policy' }), { ok: false, reason: 'denied' });
    assert.equal((await getAiPolicy(db, a.id, one.id)).enabled, false);
    assert.equal((await getAiPolicy(db, b.id, one.id)).enabled, true, 'quem não é dono vê o padrão, nunca a linha');
    await db.exec('ALTER TABLE device_permission DISABLE ROW LEVEL SECURITY');
    await assert.rejects(listIntegrations(db, a.id), /Políticas de isolamento indisponíveis/);
    await db.exec('ALTER TABLE device_permission ENABLE ROW LEVEL SECURITY');
    await db.query('DELETE FROM workspace_ai_policy');
    await db.query('DELETE FROM device WHERE id=$1', [mineDevice.id]);
    assert.equal((await db.query("SELECT 1 FROM audit_event WHERE action IN ('integration.permission','workspace.ai_policy')")).rows.length, 2);
  });

  await t.test('mensagens, respostas e conversas respeitam participação e revogação', async t => {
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
    await t.test('SSE isola contas, workspaces, reconexão, respostas, edições e revogação', async () => {
      const frames: StreamResponse[] = [];
      const client = () => {
        const res = new StreamResponse();
        frames.push(res);
        return res;
      };
      const streams: Database = { ...db, watchLive: undefined };
      const hub = liveHub(streams);
      // Usa o agendador real. Um tick já em andamento pode terminar antes do próximo despertar.
      async function receive(source: Database, ready: () => boolean) {
        const scheduler = liveHub(source);
        scheduler.wake();
        const deadline = Date.now() + 10_000;
        while (!ready() && !scheduler.stats.failed && Date.now() < deadline) await wait(10);
        assert.equal(scheduler.stats.failed, 0);
        assert(ready(), 'evento esperado não chegou');
      }
      const owner = client(), guest = client(), other = client(), reply = client(), direct = client();
      try {
        assert.equal(await openStream(streams, client().response, ta, one.id, first.id, '0'), false);
        assert.equal(await openStream(streams, client().response, ta, one.id, first.id, '0', b.id), false);
        assert(await openStream(streams, owner.response, ta, one.id, first.id, '0', a.id));
        assert.match(owner.frames, /mensagem inicial/);
        assert(await openStream(streams, guest.response, tb, one.id, first.id, root.id, b.id));
        assert(await openStream(streams, other.response, tb, two.id, second.id, '0', b.id));
        assert.match(other.frames, /mensagem de outro workspace/);
        assert(await streamChannelThread(streams, reply.response, tc, one.id, first.id, root.id, '0', c.id));
        assert.match(reply.frames, /mensagem resposta/);
        assert(await streamDirect(streams, direct.response, tc, one.id, dm, '0', c.id));
        assert.match(direct.frames, /mensagem direta/);
        const resumed = client();
        assert(await openStream(streams, resumed.response, ta, one.id, first.id, root.id, a.id));
        assert.doesNotMatch(resumed.frames, /mensagem inicial/);
        await db.query("UPDATE message SET body='edição do canal', edited_at=now(), changed_at=now() WHERE id=$1", [root.id]);
        await db.query("UPDATE direct_message SET body='edição privada', edited_at=now(), changed_at=now() WHERE conversation_id=$1", [dm]);
        await db.query("UPDATE channel_reply SET body='edição da resposta', edited_at=now(), changed_at=now() WHERE parent_id=$1", [root.id]);
        await receive(streams, () => [resumed, guest, reply, direct].every(frame => frame.frames.includes('event: updated'))
          && reply.frames.includes('"root":true'));
        assert.match(resumed.frames, /edição do canal/);
        assert.match(reply.frames, /edição do canal.*"root":true/);
        assert.match(reply.frames, /edição da resposta/);
        assert.match(direct.frames, /edição privada/);
        assert.doesNotMatch(other.frames, /edição|mensagem inicial/);
        assert.doesNotMatch(owner.frames + guest.frames, /privada|outro workspace|da resposta/);
        // Uma política mais restritiva deve valer na abertura e em cada lote, mesmo para o dono.
        await db.exec('CREATE POLICY teste_sse ON message AS RESTRICTIVE FOR SELECT TO talkbyte_chat USING (false)');
        const blocked = client();
        assert(await openStream(streams, blocked.response, ta, one.id, first.id, '0', a.id));
        await receive(streams, () => blocked.frames.split(': heartbeat').length >= 3);
        assert.doesNotMatch(blocked.frames, /edição do canal/);
        await db.exec('DROP POLICY teste_sse ON message');
        await receive(streams, () => blocked.frames.includes('event: message'));
        assert.match(blocked.frames, /edição do canal/);
        // O mesmo conteúdo desaparece para o membro removido, sem encerrar as outras contas.
        await db.query('DELETE FROM membership WHERE account_id=$1 AND workspace_id=$2', [c.id, one.id]);
        await receive(streams, () => reply.writableEnded && direct.writableEnded);
        assert.match(reply.frames, /event: revoked/);
        assert.match(direct.frames, /event: revoked/);
        assert(!owner.writableEnded && !other.writableEnded);
        assert.equal(hub.stats.failed, 0);
      } finally {
        for (const frame of frames) frame.end();
      }
      // Expira o vínculo após a consulta das edições e antes da entrega.
      let expire = false;
      const racing: Database = { ...streams, async transaction(operation) {
        const value = await db.transaction(async tx => operation({
          exec: tx.exec.bind(tx),
          async query<T>(sql: string, params?: unknown[]) {
            const result = await tx.query<T>(sql, params);
            if (sql.includes('r.changed_at') && sql.includes('FROM message')) expire = true;
            return result;
          }
        }));
        if (expire) {
          expire = false;
          await db.query("UPDATE membership SET expires_at=now()-interval '1 second' WHERE account_id=$1", [b.id]);
        }
        return value;
      } };
      const closing = client();
      try {
        assert(await openStream(racing, closing.response, tb, one.id, first.id, root.id, b.id));
        await receive(racing, () => closing.writableEnded);
        assert.match(closing.frames, /event: revoked/);
        assert.doesNotMatch(closing.frames, /edição do canal/);
      } finally { closing.end(); }
    });
    assert.deepEqual(await all(b.id, one.id), []);
    await assert.rejects(openRequest(db, b.id, tb, {
      kind: 'access', scope: 'workspace', workspace: one.id, detail: 'Vínculo vencido'
    }), /Workspace indisponível/);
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

  await t.test('chave de envio: o papel de chat não escreve a coluna e mesmo assim editar e apagar tiram o resumo', async () => {
    const key = randomUUID();
    const { rows: [room] } = await db.query<{ id: string }>("INSERT INTO channel (workspace_id, name) VALUES ($1,'chave') RETURNING id", [one.id]);
    assert(await sendChannelMessage(db, one.id, a.id, ta, room.id, 'curto', key));
    const stored = async () => (await db.query<{ id: string; key: string }>('SELECT id::text AS id, send_key AS key FROM message WHERE channel_id=$1', [room.id])).rows;
    const [{ id }] = await stored();
    await assert.rejects(scopedRead(db, 'chat', a.id, one.id, tx => tx.query('UPDATE message SET send_key=NULL WHERE id=$1', [id]), ta), { code: '42501' });
    assert(await changeMessage(db, one.id, a.id, ta, 'channel', id, 'editado'));
    assert.deepEqual(await stored(), [{ id, key }]);
    assert(await changeMessage(db, one.id, a.id, ta, 'channel', id, null));
    assert(await sendChannelMessage(db, one.id, a.id, ta, room.id, 'curto', key));
    assert.deepEqual(await stored(), [{ id, key }]);
  });
});
