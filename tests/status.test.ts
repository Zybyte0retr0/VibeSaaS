import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearStatus, setStatus, visibleStatuses } from '../apps/web/src/status.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { engines, harness } from './support/personal.ts';

for (const engine of engines) {
  test(`status personalizado: validação, quem vê, prazo e limpeza (${engine.name})`, { skip: engine.skip }, async () => {
    const h = await harness(engine.postgres);
    try {
      const owner = await h.register('Dona');
      const member = await h.register('Membra');
      const stranger = await h.register('Estranha');
      const space = await h.workspaceOf(owner);
      await space.join(member);

      // Emoji fora da lista, texto longo, contato e caractere invisível são recusados; nada é gravado.
      for (const bad of [{ emoji: '💣', body: 'x' }, { emoji: '☕', body: 'a'.repeat(81) }, { emoji: '☕', body: 'ligue 11 99999-8888' },
        { emoji: '☕', body: 'a\u202Eb' }, { emoji: '☕', body: 'x', duration: '2h' }]) {
        const response = await h.post('/profile/status', { duration: '1h', ...bad }, owner);
        assert.equal(response.status, 400, JSON.stringify(bad));
      }
      assert.equal((await h.db.query('SELECT 1 FROM account_status')).rows.length, 0);
      assert.equal((await h.post('/profile/status', { emoji: '☕', body: 'Pausa <b>curta</b>', duration: 'week' }, owner)).status, 303);
      assert.equal((await h.post('/profile/status', { emoji: '☕', body: 'x', duration: '1h' })).status, 401);
      assert.match(await h.page('/profile', owner), /Pausa &lt;b&gt;curta&lt;\/b&gt;/);

      // Quem divide o workspace vê (lista de pessoas, cabeçalho da conversa e busca de perfil); quem não divide, não.
      const conversation = await space.direct(member, owner);
      const direct = await h.page(`/direct?workspace=${space.id}&conversation=${conversation}`, member);
      assert.match(direct, /class="peer-status"><span class="status-line">/);
      assert.match(direct, /class="people-list" open/);
      assert.equal((await visibleStatuses(h.db, stranger.id, [owner.id])).size, 0);
      assert.equal((await visibleStatuses(h.db, member.id, [owner.id])).size, 1);
      // Bloqueio em qualquer sentido esconde.
      await h.db.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1, $2)', [member.id, owner.id]);
      assert.equal((await visibleStatuses(h.db, member.id, [owner.id])).size, 0);
      await h.db.query('DELETE FROM account_block');

      // Vencido some na leitura e a retenção apaga.
      await h.db.query("UPDATE account_status SET expires_at = clock_timestamp() - interval '1 second'");
      assert.equal((await visibleStatuses(h.db, member.id, [owner.id])).size, 0);
      await runRetention(h.db, {});
      assert.equal((await h.db.query('SELECT 1 FROM account_status')).rows.length, 0);

      // Sessão inválida não grava nem limpa.
      assert.equal(await setStatus(h.db, owner.id, 'x'.repeat(43), { emoji: '☕', body: '', duration: 'none' }), false);
      assert.equal(await setStatus(h.db, owner.id, owner.token, { emoji: '☕', body: '', duration: 'none' }), true);
      assert.equal(await clearStatus(h.db, owner.id, member.token), false);
      assert.equal((await h.post('/profile/status', { clear: '1' }, owner)).status, 303);
      assert.equal((await h.db.query('SELECT 1 FROM account_status')).rows.length, 0);
    } finally { await h.close(); }
  });
}
