import assert from 'node:assert/strict';
import { test } from 'node:test';

const load = (file: string) => import(new URL('../apps/bridge/adapters/' + file + '.mjs', import.meta.url).href);
const { createRegistry } = await load('registry');
const { textEvents } = await load('contract');

test('v3 aceita uma fábrica sintética sem alterar v2 e limita os eventos', async () => {
  const fixture = {
    id: 'fixture', kind: 'sdk', contractVersion: 3,
    detect: async () => ({ available: true, version: '1.0' }),
    capabilities: () => ['detect', 'auth.status', 'chat.text'],
    authStatus: async () => 'ok', models: async () => ['small'],
    async *start() { yield '😀'.repeat(1025); }
  };
  const registry = createRegistry([{ id: 'fixture', create: () => fixture }]);
  assert.equal((await registry.connect('fixture', 'small')).execution, undefined);
  const { execution } = await registry.gateway('fixture', 'small');
  const events = [];
  for await (const e of textEvents(execution, { signal: new AbortController().signal })) events.push(e.seq);
  assert.deepEqual(events, [1, 2, 3]);
  fixture.authStatus = async () => 'unknown';
  assert.equal((await registry.gateway('fixture', 'small')).execution, undefined);
  fixture.capabilities = () => ['detect', 'cancel.confirm'];
  await assert.rejects(registry.gateway('fixture', 'small'));
  await assert.rejects(registry.gateway('unknown', 'small'));
});

import { exerciseGateway } from './gateway-scenario.ts';
import { openDatabase } from '../apps/web/src/database.ts';

test('1012: conexões independentes, capacidades, concorrência e revogação', async () => {
  const db = await openDatabase();
  try { await exerciseGateway(db); } finally { await db.close(); }
});
