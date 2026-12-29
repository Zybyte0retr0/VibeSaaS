import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workspaceNews } from '../apps/web/src/dashboard.ts';
import { markDelivered, markRead, markUnread } from '../apps/web/src/read-state.ts';
import { engines, harness } from './support/personal.ts';

for (const engine of engines) {
  test(`marcar como não lida: volta o ponto, segura a entrega ao vivo e solta ao reabrir (${engine.name})`, { skip: engine.skip }, async () => {
    const h = await harness(engine.postgres);
    try {
      const owner = await h.register('Dona');
      const member = await h.register('Membra');
      const stranger = await h.register('Estranha');
      const space = await h.workspaceOf(owner);
      await space.join(member);
      const first = await space.send(owner, 'um');
      const second = await space.send(owner, 'dois');
      const conversation = await space.direct(owner, member);
      const direct = await space.sendDirect(owner, conversation, 'três');
      await h.page(`/?workspace=${space.id}&channel=${space.channel}`, member);
      await h.page(`/direct?workspace=${space.id}&conversation=${conversation}`, member);
      const news = async () => {
        const found = await workspaceNews(h.db, space.id, member.id);
        return [found.channels[0]?.unread ?? 0, found.directs[0]?.unread ?? 0];
      };
      assert.deepEqual(await news(), [0, 0]);

      const unread = (kind: string, id: string, who = member) => h.post(`/messages/unread?workspace=${space.id}`, { kind, id }, who);
      const back = await unread('channel', second);
      assert.equal(back.headers.get('location'), `/?channel=${space.channel}&workspace=${space.id}&keep=1#m-channel-${second}`);
      assert.equal((await unread('direct', direct)).status, 303);
      assert.deepEqual(await news(), [1, 1]);
      // A tela para onde volta e a entrega ao vivo não marcam de novo.
      assert.match(await h.page(back.headers.get('location')!.split('#')[0], member), /class="kept"/);
      await markRead(h.db, space.id, member.id, member.token, 'channel', space.channel, second, true);
      markDelivered(h.db, space.id, member.id, member.token, 'direct', conversation, [{ id: direct }]);
      await new Promise(resolve => setTimeout(resolve, 200));
      assert.deepEqual(await news(), [1, 1]);
      // Marcar uma posterior não avança o ponto já mais antigo.
      assert.equal((await unread('channel', first)).status, 303);
      assert.equal((await unread('channel', second)).status, 303);
      assert.deepEqual(await news(), [2, 1]);
      // Sair e voltar.
      await h.page(`/?workspace=${space.id}&channel=${space.channel}`, member);
      await h.page(`/direct?workspace=${space.id}&conversation=${conversation}`, member);
      assert.deepEqual(await news(), [0, 0]);
      assert.equal((await h.db.query('SELECT 1 FROM channel_read WHERE held')).rows.length, 0);

      // Sem acesso, resposta de thread ou valor forjado: recusa igual.
      assert.equal((await unread('channel', first, stranger)).status, 404);
      assert.equal((await unread('thread', first)).status, 404);
      assert.equal(await markUnread(h.db, space.id, stranger.id, stranger.token, 'channel', first), undefined);
      assert.equal(await markUnread(h.db, space.id, stranger.id, stranger.token, 'direct', direct), undefined);
      assert.equal(await markUnread(h.db, space.id, member.id, 'x'.repeat(43), 'channel', first), undefined);
      assert.deepEqual(await news(), [0, 0]);
    } finally { await h.close(); }
  });
}
