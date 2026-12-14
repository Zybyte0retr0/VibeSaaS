import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentNotices } from '../apps/web/src/agent-notices.ts';

test('limites por instância rejeitam replay, estimativas e vazamento entre dispositivos', () => {
  const inbox = new AgentNotices();
  const now = Date.now();
  const report = (device: string, state: string, offset: number, cycle = 1) =>
    inbox.report(device, new URLSearchParams({ provider: 'fixture', model: 'a', state,
      observedAt: String(now + offset), cycle: String(cycle) }), now);
  const mine = new Set(['one']);
  assert(!report('one', 'estimated', -9));
  assert(!report('one', 'available', 100));
  assert(report('one', 'limited', -8));
  assert(report('two', 'available', -7));
  assert.equal(inbox.list(mine).length, 0);
  assert(report('one', 'available', -6));
  assert(!report('one', 'limited', -5));
  assert(report('one', 'available', -4));
  assert(report('one', 'limited', -3, 2));
  assert(!report('one', 'available', -2));
  assert.equal(inbox.list(mine).length, 1);
  assert(!inbox.read(new Set(['two']), inbox.list(mine)[0].id));
  assert(report('one', 'available', -1, 2));
  assert.equal(inbox.list(mine).length, 2);
  inbox.forget('one');
  assert.deepEqual(inbox.list(mine), []);
});

test('adaptador de cota não ganha permissão de execução nem transmite campos extras', async () => {
  const { createRegistry } = await import(new URL('../apps/bridge/adapters/registry.mjs', import.meta.url).href);
  const entry = { id: 'fixture', create: () => ({
    models: async () => ['a'], streamText() { throw new Error('unexpected'); },
    readLimit: async () => ({ cycle: 2, observedAt: Date.now(), state: 'limited', private: 'discard' })
  }) };
  assert.throws(() => createRegistry([entry, entry]));
  const registry = createRegistry([entry]);
  await assert.rejects(registry.connect('unregistered', 'a'));
  await assert.rejects(registry.connect('fixture', 'b'));
  const connection = await registry.connect('fixture', 'a');
  assert.equal(connection.execution, undefined);
  assert(await connection.reportLimit(async (endpoint: string, fields: object) => {
    assert.equal(endpoint, 'limit');
    assert.deepEqual(Object.keys(fields).sort(), ['cycle', 'model', 'observedAt', 'provider', 'state']);
    return { status: 204 };
  }));
});
