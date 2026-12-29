import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workspaceNews } from '../apps/web/src/dashboard.ts';
import { setMute } from '../apps/web/src/mutes.ts';
import { pageMarks } from '../apps/web/src/marks.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { engines, harness } from './support/personal.ts';

for (const engine of engines) {
  test(`silenciar: contadores, menções, prazo e acesso (${engine.name})`, { skip: engine.skip }, async () => {
    const h = await harness(engine.postgres);
    try {
      const owner = await h.register('Dona');
      const member = await h.register('Membra');
      const stranger = await h.register('Estranha');
      const space = await h.workspaceOf(owner);
      await space.join(member);
      const { rows: [{ username }] } = await h.db.query<{ username: string }>('SELECT username FROM account WHERE id=$1', [member.id]);
      const conversation = await space.direct(owner, member);
      await space.send(owner, 'sem menção');
      await space.send(owner, `olá @${username}`);
      await space.sendDirect(owner, conversation, 'direta');
      const counts = async () => {
        const news = await workspaceNews(h.db, space.id, member.id);
        return { channel: news.channels[0]?.unread ?? 0, direct: news.directs[0]?.unread ?? 0, mentions: news.mentions.length };
      };
      assert.deepEqual(await counts(), { channel: 2, direct: 1, mentions: 1 });

      // Silenciado: a conversa direta some do contador e o canal conta só a menção.
      const mute = (fields: Record<string, string>, who = member) => h.post(`/mute?workspace=${space.id}`, fields, who);
      assert.equal((await mute({ kind: 'channel', target: space.channel, duration: '1h' })).status, 303);
      assert.equal((await mute({ kind: 'direct', target: conversation, duration: 'tomorrow' })).status, 303);
      assert.deepEqual(await counts(), { channel: 1, direct: 0, mentions: 1 });
      assert.equal((await pageMarks(h.db, space.id, member.id, 'channel')).mentions.get(space.channel), 1);
      const { rows: [spare] } = await h.db.query<{ id: string }>("INSERT INTO channel (workspace_id, name) VALUES ($1, 'outro') RETURNING id", [space.id]);
      const other = await h.page(`/?workspace=${space.id}&channel=${spare.id}`, member);
      assert.match(other, /class="muted"><span>#<\/span> geral<span class="mute-mark">/);
      assert.match(other, /aria-label="1 menção não lida"/);

      // Com as menções silenciadas também, nada conta.
      assert.equal((await mute({ kind: 'channel', target: space.channel, duration: 'forever', mentions: '1' })).status, 303);
      assert.deepEqual(await counts(), { channel: 0, direct: 0, mentions: 0 });
      assert.equal((await pageMarks(h.db, space.id, member.id, 'channel')).mentions.size, 0);
      // A preferência é só de quem silenciou.
      assert.equal((await pageMarks(h.db, space.id, owner.id, 'channel')).channels.size, 0);

      // Prazo vencido volta a contar e a retenção apaga; reativar também.
      await h.db.query("UPDATE account_mute SET until_at = clock_timestamp() - interval '1 second' WHERE channel_id IS NOT NULL");
      assert.equal((await pageMarks(h.db, space.id, member.id, 'channel')).channels.size, 0);
      await runRetention(h.db, {});
      assert.equal((await h.db.query('SELECT 1 FROM account_mute')).rows.length, 1);
      assert.equal((await mute({ kind: 'direct', target: conversation, duration: 'off' })).status, 303);
      assert.deepEqual(await counts(), { channel: 2, direct: 1, mentions: 1 });

      // Sem acesso, sem sessão ou com valor forjado: mesma recusa e nada gravado.
      assert.equal((await mute({ kind: 'channel', target: space.channel, duration: '1h' }, stranger)).status, 404);
      assert.equal((await mute({ kind: 'channel', target: space.channel, duration: '2h' })).status, 404);
      assert.equal(await setMute(h.db, space.id, stranger.id, stranger.token, 'channel', space.channel, '1h', false), undefined);
      assert.equal(await setMute(h.db, space.id, member.id, 'x'.repeat(43), 'channel', space.channel, '1h', false), undefined);
      assert.equal((await h.db.query('SELECT 1 FROM account_mute')).rows.length, 0);
    } finally { await h.close(); }
  });
}
