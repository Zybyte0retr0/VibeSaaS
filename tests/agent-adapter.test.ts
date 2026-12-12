import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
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

test('remote provider dispatch requires explicit consent and a fresh running state', async () => {
  const { executeRemoteAgent } = await import(new URL('remote-agent.mjs', modules).href);
  const job = {
    ...scope(), id: '11111111-1111-4111-8111-111111111111', device: 'local-test',
    operation: 'agent.text.generate', version: 2
  };
  for (const [decision, state, expected] of [
    ['yes', 'running', 'denied'], [false, 'running', 'denied'], [true, 'revoked', 'revoked'],
    [true, 'interrupted', 'interrupted'], [true, 'expired', 'expired'], [true, 'cancelling', 'cancelled'],
    [true, 'invalid', 'unavailable'], [true, 'offline', 'unavailable'], [true, 'running', 'completed']
  ] as const) {
    let calls = 0;
    const sequence: string[] = [];
    const result = await executeRemoteAgent({
      model: job.model, approve: () => decision,
      request: async (endpoint: string, fields: { action?: string }) => {
        sequence.push(fields.action ?? endpoint);
        if (endpoint === 'next') return Response.json(job);
        if (endpoint === 'grant') return Response.json({ token: 'x'.repeat(43), expiresAt: job.expiresAt });
        if (endpoint === 'state') {
          await new Promise(resolve => setImmediate(resolve));
          assert.equal(calls, 0);
          if (state === 'offline') throw new Error('offline');
          return Response.json({ state });
        }
        return new Response(null, { status: 204 });
      },
      adapter: { async *streamText() {
        calls++;
        sequence.push('provider');
        yield { type: 'text', text: 'ok' };
      } }
    });
    assert.equal(result, expected);
    assert.equal(calls, expected === 'completed' ? 1 : 0);
    if (expected === 'denied') assert.deepEqual(sequence, ['next', 'deny']);
    if (state === 'cancelling') assert.deepEqual(sequence, ['next', 'grant', 'state', 'cancelled_before_dispatch']);
    if (expected === 'completed') assert.deepEqual(sequence, ['next', 'grant', 'state', 'dispatch', 'state', 'provider', 'text', 'completed']);
  }
});

test('post-dispatch failures block execution and late cancellation cannot attest a transport abort', async () => {
  const { executeRemoteAgent } = await import(new URL('remote-agent.mjs', modules).href);
  for (const mode of ['offline', 'malformed', 'interrupted', 'late-cancel']) {
    const job = { ...scope(), id: '11111111-1111-4111-8111-111111111111', device: 'fixture',
      operation: 'agent.text.generate', version: 2 };
    let dispatched = false;
    let calls = 0;
    const actions: string[] = [];
    const result = await executeRemoteAgent({
      model: job.model, approve: () => true,
      request: async (endpoint: string, fields: { action: string }) => {
        if (endpoint === 'next') return Response.json(job);
        if (endpoint === 'grant') return Response.json({ token: 'x'.repeat(43), expiresAt: job.expiresAt });
        if (endpoint === 'state') {
          if (dispatched && mode === 'offline') throw new Error('offline');
          if (dispatched && mode === 'malformed') return new Response('{');
          if (dispatched && mode === 'interrupted') return Response.json({ state: 'interrupted' });
          return Response.json({ state: calls ? 'cancelling' : 'running' });
        }
        if (endpoint === 'dispatch') dispatched = true;
        if (endpoint === 'event') actions.push(fields.action);
        return new Response(null, { status: fields.action === 'completed' ? 409 : 204 });
      },
      adapter: { async *streamText() { calls++; yield { type: 'completed' }; } }
    });
    assert(dispatched);
    assert.equal(calls, mode === 'late-cancel' ? 1 : 0);
    assert.equal(result, mode === 'late-cancel' ? 'cancelled' : 'unavailable');
    assert.deepEqual(actions, mode === 'late-cancel' ? ['completed', 'cancelled_unconfirmed'] : []);
  }
});

test('cancelling a streaming response closes the loopback HTTP connection', { timeout: 8000 }, async t => {
  const { executeRemoteAgent } = await import(new URL('remote-agent.mjs', modules).href);
  const closed = Promise.withResolvers<void>();
  const server = createServer((req, res) => {
    req.resume();
    res.once('close', () => closed.resolve());
    res.write('{"message":{"content":"partial"}}\n');
  });
  t.after(() => { server.close(); server.closeAllConnections(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const adapter = createOllamaAdapter({
    transport: (url: URL, options: RequestInit) => fetch('http://127.0.0.1:' + address.port + url.pathname, options)
  });
  const job = { ...scope(), id: '11111111-1111-4111-8111-111111111111', device: 'fixture',
    operation: 'agent.text.generate', version: 2 };
  const actions: string[] = [];
  const result = await executeRemoteAgent({
    model: job.model, approve: () => true, adapter,
    request: async (endpoint: string, fields: { action: string }) => {
      if (endpoint === 'next') return Response.json(job);
      if (endpoint === 'grant') return Response.json({ token: 'x'.repeat(43), expiresAt: job.expiresAt });
      if (endpoint === 'state') return Response.json({ state: actions.includes('text') ? 'cancelling' : 'running' });
      if (endpoint === 'event') actions.push(fields.action);
      return new Response(null, { status: 204 });
    }
  });
  assert.equal(result, 'cancelled');
  assert.deepEqual(actions, ['text', 'cancelled']);
  await closed.promise;
});
