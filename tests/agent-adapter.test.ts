import { localModel } from './ollama-fixture.ts';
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
  const paths: string[] = [];
  const adapter = createOllamaAdapter({
    transport: async (url: URL, options: RequestInit) => {
      paths.push(url.pathname);
      assert.equal(url.hostname, '127.0.0.1');
      assert.equal(options.redirect, 'error');
      if (url.pathname === '/api/version') return new Response('{"version":"0.12.0"}');
      if (url.pathname === '/api/tags') return Response.json({ models: [localModel(scope().model)] });
      assert.equal(url.pathname, '/api/chat');
      const fields = JSON.parse(String(options.body));
      assert.equal(fields.model, 'test-model:latest:local');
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
  assert.deepEqual(paths, ['/api/version', '/api/tags', '/api/chat']);
});

test('adapter cancels transport after permission revocation and rejects truncated output', async () => {
  let transportSignal: AbortSignal | null | undefined;
  const adapter = createOllamaAdapter({
    transport: async (url: URL, options: RequestInit) => {
      if (url.pathname === '/api/tags') return Response.json({ models: [localModel(scope().model)] });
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
    if (req.url === '/api/tags') {
      res.end(JSON.stringify({ models: [localModel(scope().model)] }));
      return;
    }
    assert.equal(req.url, '/api/chat');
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

test('Ollama rechecks a previously local alias after approval and never sends to an ambiguous target', async () => {
  const name = 'model:latest';
  const row = localModel(name);
  const cases: [string, () => Response][] = [
    ['removed', () => Response.json({ models: [] })],
    ['remote alias', () => Response.json({ models: [{ ...row, remote_host: 'https://example.invalid' }] })],
    ['remote model', () => Response.json({ models: [{ ...row, remote_model: 'other' }] })],
    ['empty marker', () => Response.json({ models: [{ ...row, remote_host: '' }] })],
    ['invalid marker', () => Response.json({ models: [{ ...row, remote_model: null }] })],
    ['nested remote', () => Response.json({ models: [{ ...row, details: { ...row.details, remote_host: 'external' } }] })],
    ['name only', () => Response.json({ models: [{ name }] })],
    ['different model', () => Response.json({ models: [{ ...row, model: 'other' }] })],
    ['missing weights', () => Response.json({ models: [{ ...row, size: 0 }] })],
    ['invalid digest', () => Response.json({ models: [{ ...row, digest: 'unknown' }] })],
    ['unknown format', () => Response.json({ models: [{ ...row, details: {} }] })],
    ['duplicate', () => Response.json({ models: [row, row] })],
    ['conflict', () => Response.json({ models: [row, { ...row, remote_model: 'other' }] })],
    ['shadowed', () => Response.json({ models: [{ ...row, name: 'other' }, row] })],
    ['case collision', () => Response.json({ models: [row, localModel(name.toUpperCase())] })],
    ['default tag collision', () => Response.json({ models: [row, localModel('model')] })],
    ['conflicting source', () => Response.json({ models: [{ ...row, source: 'cloud' }] })],
    ['duplicate JSON field', () => new Response('{"models":[],"models":[' + JSON.stringify(row) + ']}')],
    ['partial HTTP response', () => Response.json({ models: [row] }, { status: 206 })],
    ['error payload', () => Response.json({ error: 'failed', models: [row] })],
    ['wrong schema', () => Response.json({ models: row })],
    ['invalid JSON', () => new Response('{')],
    ['oversized', () => Response.json({ models: [row], padding: ' '.repeat(65536) })],
    ['HTTP failure', () => Response.json({ models: [row] }, { status: 503 })],
    ['network failure', () => { throw new Error('offline'); }]
  ];
  for (const [label, changed] of cases) {
    const paths: string[] = [];
    const adapter = createOllamaAdapter({ transport: async (url: URL, options: RequestInit) => {
      paths.push(url.pathname);
      if (url.pathname === '/api/chat') return new Response('{"done":true}\n');
      assert.equal(url.origin, 'http://127.0.0.1:11434');
      assert.equal(options.body, undefined);
      assert.equal(options.redirect, 'error');
      return paths.length === 1 ? Response.json({ models: [row] }) : changed();
    } });
    assert.deepEqual(await adapter.models(), [name]);
    const run = createLocalAgentSession(adapter, { ...scope(), model: name });
    await assert.rejects(collect(run.run()), /origem local/i, label);
    assert.deepEqual(paths, ['/api/tags', '/api/tags'], label);
  }
});

test('Ollama blocks cloud selectors even with apparently local metadata', async () => {
  for (const model of ['model:cloud', 'model:ClOuD', 'model:7b:cloud', 'model:7B-CLOUD',
    'model-cloud', 'model-cloud:latest', 'model:local', 'model:cloud:local']) {
    let sent = 0;
    const adapter = createOllamaAdapter({ transport: async (url: URL) => {
      if (url.pathname === '/api/chat') sent++;
      return Response.json({ models: [localModel(model)] });
    } });
    assert.deepEqual(await adapter.models(), []);
    await assert.rejects(collect(createLocalAgentSession(adapter, { ...scope(), model }).run()));
    assert.equal(sent, 0, model);
  }
});

test('remote Ollama checks consent, cancellation and grant expiry across model discovery', async t => {
  const { executeRemoteAgent } = await import(new URL('remote-agent.mjs', modules).href);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  for (const mode of ['deny', 'cancel', 'revoke', 'expire', 'offline', 'remote', 'local']) {
    const job = { ...scope(), id: '11111111-1111-4111-8111-111111111111', device: 'fixture',
      operation: 'agent.text.generate', version: 2 };
    let lookup = false;
    let approvals = 0;
    const actions: string[] = [];
    const sent: string[] = [];
    const adapter = createOllamaAdapter({
      transport: async (url: URL, options: RequestInit) => {
        if (url.pathname === '/api/tags') {
          assert.equal(approvals, 1);
          assert.equal(options.body, undefined);
          assert.equal(options.cache, 'no-store');
          lookup = true;
          if (mode === 'expire') now += 1000;
          const row = localModel(job.model);
          return Response.json({ models: [mode === 'remote' ? { ...row, remote_model: 'other' } : row] });
        }
        sent.push(url.pathname);
        assert.equal(JSON.parse(String(options.body)).model, 'test-model:latest:local');
        return new Response('{"done":true}\n');
      }
    });
    const result = await executeRemoteAgent({
      model: job.model, adapter, approve: () => { approvals++; return mode !== 'deny'; },
      request: async (endpoint: string, fields: { action: string }) => {
        if (endpoint === 'next') return Response.json(job);
        if (endpoint === 'grant') return Response.json({ token: 'x'.repeat(43), expiresAt: job.expiresAt - 4000 });
        if (endpoint === 'state') {
          if (lookup && mode === 'revoke') return new Response(null, { status: 401 });
          if (lookup && mode === 'offline') throw new Error('offline');
          return Response.json({ state: lookup && mode === 'cancel' ? 'cancelling' : 'running' });
        }
        if (endpoint === 'event') actions.push(fields.action);
        return new Response(null, { status: 204 });
      }
    });
    assert.equal(approvals, 1);
    assert.equal(lookup, mode !== 'deny');
    assert.deepEqual(sent, mode === 'local' ? ['/api/chat'] : [], mode);
    if (mode === 'cancel') assert.deepEqual(actions, ['cancelled_before_provider']);
    if (mode === 'deny') assert.deepEqual(actions, ['deny']);
    if (mode === 'revoke' || mode === 'offline') assert.deepEqual(actions, []);
    if (mode === 'expire' || mode === 'remote') assert.deepEqual(actions, ['failed']);
    if (mode === 'local') assert.equal(result, 'completed');
  }
});

test('revoking an active model lookup aborts the request and prevents chat even if the lookup returns', async () => {
  const checking = Promise.withResolvers<AbortSignal>();
  const resume = Promise.withResolvers<void>();
  let sent = 0;
  const adapter = createOllamaAdapter({ transport: async (url: URL, options: RequestInit) => {
    if (url.pathname === '/api/tags') {
      checking.resolve(options.signal!);
      await resume.promise;
    } else sent++;
    return Response.json({ models: [localModel(scope().model)] });
  } });
  const session = createLocalAgentSession(adapter, scope());
  const pending = collect(session.run());
  const signal = await checking.promise;
  session.revoke();
  assert.equal(signal.aborted, true);
  resume.resolve();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(sent, 0);
});

test('Ollama stops a stalled HTTP inventory lookup without sending the prompt', { timeout: 8000 }, async t => {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url!);
    req.resume();
    res.write('{"models":[');
  });
  t.after(() => { server.close(); server.closeAllConnections(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const adapter = createOllamaAdapter({
    transport: (url: URL, options: RequestInit) => fetch('http://127.0.0.1:' + address.port + url.pathname, options)
  });
  await assert.rejects(collect(createLocalAgentSession(adapter, scope()).run()), /origem local/i);
  assert.deepEqual(paths, ['/api/tags']);
});
