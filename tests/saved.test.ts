import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeSaved, listSaved, setSaved } from '../apps/web/src/saved.ts';
import { maxSavedMessages } from '../apps/web/src/limits.ts';
import { engines, harness } from './support/personal.ts';

for (const engine of engines) {
  test(`salvar para depois: privado, com o acesso conferido na consulta e teto (${engine.name})`, { skip: engine.skip }, async () => {
    const h = await harness(engine.postgres);
    try {
      const owner = await h.register('Dona');
      const member = await h.register('Membra');
      const stranger = await h.register('Estranha');
      const space = await h.workspaceOf(owner);
      await space.join(member);
      const message = await space.send(owner, 'guardar <esta>');
      const conversation = await space.direct(owner, member);
      const direct = await space.sendDirect(owner, conversation, 'direta guardada');
      assert.equal((await h.post(`/threads/reply?workspace=${space.id}&channel=${space.channel}&message=${message}`, { body: 'resposta guardada' }, owner)).status, 303);
      const { rows: [{ id: reply }] } = await h.db.query<{ id: string }>('SELECT max(id)::text AS id FROM channel_reply');

      const save = (kind: string, id: string, who = member, value = '1') => h.post(`/messages/save?workspace=${space.id}`, { kind, id, save: value }, who);
      for (const [kind, id] of [['channel', message], ['thread', reply], ['direct', direct]]) {
        assert.equal((await save(kind, id)).status, 303, kind);
        assert.equal((await save(kind, id)).status, 303, 'salvar duas vezes não duplica');
      }
      let items = await listSaved(h.db, member.id);
      assert.deepEqual(items.map(item => item.kind).sort(), ['channel', 'direct', 'thread']);
      assert.equal((await listSaved(h.db, owner.id)).length, 0, 'é só de quem salvou');
      const page = await h.page('/saved', member);
      assert.match(page, /guardar &lt;esta&gt;/);
      assert.match(page, new RegExp(`#m-channel-${message}`));
      assert.match(await h.page(`/?workspace=${space.id}`, member), /Remover dos salvos/);

      // Sem acesso ao workspace: mesma recusa, nada gravado. Outra conta não conclui nem remove.
      assert.equal((await save('channel', message, stranger)).status, 404);
      assert.equal(await setSaved(h.db, space.id, stranger.id, stranger.token, 'channel', message, true), undefined);
      assert.equal(await changeSaved(h.db, stranger.id, stranger.token, items[0].id, 'remove'), false);
      assert.equal((await h.post('/saved', { id: items[0].id, action: 'remove' }, stranger)).status, 404);

      // Concluir, reabrir e remover.
      const first = items.find(item => item.kind === 'channel')!;
      assert.equal((await h.post('/saved', { id: first.id, action: 'done' }, member)).status, 303);
      assert.equal((await listSaved(h.db, member.id, first.id))[0].done, true);
      assert.equal((await h.post('/saved', { id: first.id, action: 'reopen' }, member)).status, 303);
      assert.equal((await h.post('/saved', { id: first.id, action: 'open' }, member)).headers.get('location'),
        `/?workspace=${space.id}&channel=${space.channel}#m-channel-${message}`);

      // Mensagem apagada some; acesso perdido também (a linha continua só para o dono dela).
      assert.equal((await h.post(`/messages/delete?workspace=${space.id}`, { kind: 'direct', id: direct }, owner)).status, 303);
      items = await listSaved(h.db, member.id);
      assert.deepEqual(items.map(item => item.kind).sort(), ['channel', 'thread']);
      assert.equal((await save('direct', direct)).status, 404);
      await h.db.query('DELETE FROM membership WHERE workspace_id = $1 AND account_id = $2', [space.id, member.id]);
      assert.equal((await listSaved(h.db, member.id)).length, 0);
      assert.doesNotMatch(await h.page('/saved', member), /guardar &lt;esta&gt;/);
      assert.equal((await h.post('/saved', { id: first.id, action: 'open' }, member)).status, 404);

      // Teto por conta.
      await h.db.query(`INSERT INTO message (channel_id, author_id, body) SELECT $1, $2, 'lote ' || i FROM generate_series(1, $3::int) i`, [space.channel, owner.id, maxSavedMessages]);
      await h.db.query("INSERT INTO saved_message (account_id, message_id) SELECT $1, id FROM message WHERE body LIKE 'lote %'", [owner.id]);
      await assert.rejects(setSaved(h.db, space.id, owner.id, owner.token, 'channel', message, true), /mensagens salvas/);
      assert.equal((await save('channel', message, owner)).status, 409);
    } finally { await h.close(); }
  });
}
