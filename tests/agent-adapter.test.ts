import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

const modules = pathToFileURL(resolve('apps/bridge/adapters') + '/');
const { createOllamaAdapter } = await import(new URL('ollama.mjs', modules).href);
const { createLocalAgentSession } = await import(new URL('local-session.mjs', modules).href);
type AgentEvent = { sequence: number; type: string; text?: string };
async function collect(events: AsyncIterable<AgentEvent>) {
  const values: AgentEvent[] = [];
  for await (const event of events) values.push(event);
  return values;
}
const scope = () => ({ model: 'test-model', prompt: 'Synthetic text', approved: true, expiresAt: Date.now() + 5000 });

test('adapter detects version, submits structured inference and rejects grant replay', async () => {
  const adapter = createOllamaAdapter({
    transport: async (url: URL, options: RequestInit) => {
      assert.equal(url.hostname, '127.0.0.1');
      assert.equal(options.redirect, 'error');
      if (url.pathname === '/api/version') return new Response('{"version":"0.12.0"}');
      assert.equal(url.pathname, '/api/chat');
      const fields = JSON.parse(String(options.body));
      assert.equal(fields.model, 'test-model');
      assert.equal(fields.stream, true);
      assert.equal(fields.tools, undefined);
      return new Response('{"message":{"content":"sample"},"done":false}\n{"done":true}\n');
    }
  });
  assert.equal((await adapter.detect()).version, '0.12.0');
  assert.throws(() => createLocalAgentSession(adapter, { ...scope(), approved: false }));
  assert.throws(() => createLocalAgentSession(adapter, { ...scope(), expiresAt: 1 }));
  const run = createLocalAgentSession(adapter, scope());
  const values = await collect(run.run());
  assert.deepEqual(values.map(({ sequence, type }) => [sequence, type]), [[1, 'text'], [2, 'completed']]);
  await assert.rejects(() => collect(run.run()));
});

test('adapter cancels transport after permission revocation and rejects truncated output', async () => {
  let transportSignal: AbortSignal | null | undefined;
  const adapter = createOllamaAdapter({
    transport: async (_url: URL, options: RequestInit) => {
      transportSignal = options.signal;
      return new Response('{"message":{"content":"partial"}}\n');
    }
  });
  const revoked = createLocalAgentSession(adapter, scope());
  const events = revoked.run();
  assert.equal((await events.next()).value.text, 'partial');
  revoked.revoke();
  assert.equal(transportSignal?.aborted, true);
  await assert.rejects(() => events.next());
  await assert.rejects(() => collect(createLocalAgentSession(adapter, scope()).run()), /sem confirmação/);
  const unavailable = createOllamaAdapter({ transport: async () => new Response(null, { status: 503 }) });
  assert.equal((await unavailable.detect()).available, false);
});
