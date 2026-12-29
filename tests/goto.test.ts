import assert from 'node:assert/strict';
import { test } from 'node:test';
import { engines, harness } from './support/personal.ts';

type Item = { group: string; label: string; href?: string; post?: string; fields?: Record<string, string> };

for (const engine of engines) {
  test(`"Ir para…" só lista o que a conta já pode ver (${engine.name})`, { skip: engine.skip }, async () => {
    const h = await harness(engine.postgres);
    try {
      const owner = await h.register('Dona');
      const member = await h.register('Membra');
      const guest = await h.register('Convidada');
      const stranger = await h.register('Estranha');
      const space = await h.workspaceOf(owner);
      await space.join(member);
      await space.join(guest, 'guest');
      await h.db.query("INSERT INTO channel (workspace_id, name) VALUES ($1, 'projeto')", [space.id]);
      const created = await h.post('/communities', { name: 'Segreda', topic: 't', language: 'l', locale: 'p', description: '', visibility: 'approval' }, owner);
      const community = created.headers.get('location')!.split('/').at(-1)!;
      const list = async (who: typeof owner) => {
        const response = await h.get('/goto.json', who);
        assert.equal(response.status, 200);
        return (await response.json() as { items: Item[] }).items;
      };
      const labels = (items: Item[], group: string) => items.filter(item => item.group === group).map(item => item.label);

      let items = await list(member);
      assert.deepEqual(labels(items, 'Canais'), ['#geral', '#projeto']);
      assert.deepEqual(labels(items, 'Pessoas'), ['Dona']);
      assert.equal(items.find(item => item.group === 'Pessoas')!.post?.startsWith('/direct/start?workspace='), true);
      assert.deepEqual(labels(items, 'Comunidades'), []);
      assert.ok(!labels(items, 'Páginas').includes('Dispositivos'));
      // A pessoa sem conversa abre pelo mesmo formulário da tela; com conversa vira link.
      const person = items.find(item => item.group === 'Pessoas')!;
      assert.equal((await h.post(person.post!, person.fields!, member)).status, 303);
      items = await list(member);
      assert.match(items.find(item => item.group === 'Pessoas')!.href!, /^\/direct\?workspace=.*&conversation=/);

      // Bloqueio em qualquer sentido tira a pessoa.
      await h.db.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1, $2)', [owner.id, member.id]);
      items = await list(member);
      assert.deepEqual(labels(items, 'Pessoas'), []);
      assert.deepEqual(labels(items, 'Conversas diretas'), []);
      await h.db.query('DELETE FROM account_block');

      // Convidado não vê pessoas; quem não é do workspace não vê nada dele; comunidade só de quem participa.
      assert.deepEqual(labels(await list(guest), 'Pessoas'), []);
      const outside = await list(stranger);
      assert.ok(!labels(outside, 'Canais').includes('#projeto'));
      assert.ok(!labels(outside, 'Pessoas').includes('Dona'));
      assert.ok(!JSON.stringify(outside).includes(community));
      const own = await list(owner);
      assert.deepEqual(labels(own, 'Comunidades'), ['Segreda']);
      assert.ok(labels(own, 'Páginas').includes('Dispositivos'));
      assert.equal((await h.get('/goto.json')).status, 401);

      // O script só é pedido com sessão.
      assert.match(await h.page('/settings', owner), /src="\/goto\.js"/);
      assert.doesNotMatch(await (await h.get('/login')).text(), /goto\.js/);
      // A janela da ligação fica sem ele: navegar dali derrubaria a chamada.
      const geral = (await h.db.query<{ id: string }>("SELECT id FROM channel WHERE workspace_id = $1 AND name = 'projeto'", [space.id])).rows[0].id;
      const call = await h.page(`/call/room?workspace=${space.id}&channel=${geral}`, owner);
      assert.match(call, /data-call-room/);
      assert.doesNotMatch(call, /goto\.js/);
    } finally { await h.close(); }
  });
}
