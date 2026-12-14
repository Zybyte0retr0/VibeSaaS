import { localModel } from './ollama-fixture.ts';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

const { ollamaInventory, validateOllama } = await import(pathToFileURL(
  resolve('apps/bridge/adapters/ollama-validation.mjs')
).href);

const local = localModel('local-model:latest');
const model = local.name;

function fixture({ finish = true, inventory = [local] } = {}) {
  let generated = 0;
  let reads = 0;
  let aborted = false;
  return {
    get results() { return { generated, reads, aborted }; },
    transport: async (url: URL, options: RequestInit) => {
      assert.equal(url.origin, 'http://127.0.0.1:11434');
      assert.equal(options.redirect, 'error');
      if (url.pathname === '/api/version') return Response.json({ version: '0.13.2' });
      if (url.pathname === '/api/tags') {
        reads++;
        return Response.json({ models: inventory });
      }
      assert.equal(url.pathname, '/api/chat');
      assert.equal(options.method, 'POST');
      const body = JSON.parse(String(options.body));
      assert.equal(body.model, model + ':local');
      assert.equal(body.options.num_predict, 64);
      assert.equal(body.options.num_ctx, 2048);
      assert.equal(body.tools, undefined);
      assert.equal(body.stream, true);
      generated++;
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode('{"message":{"content":"synthetic-output"}}\n'));
          if (finish) {
            controller.enqueue(encoder.encode('{"done":true,"eval_count":11}\n'));
            controller.close();
          } else {
            options.signal?.addEventListener('abort', () => {
              aborted = true;
              controller.error(options.signal?.reason);
            }, { once: true });
          }
        }
      }));
    }
  };
}

test('validação Ollama mede o primeiro trecho e guarda apenas metadados ao concluir', async () => {
  const server = fixture();
  const report = await validateOllama({ model, transport: server.transport, approve: async (proposal: unknown) => {
    assert.equal((proposal as { model: string }).model, model);
    return true;
  } });
  assert.equal(report.status, 'completed');
  assert.equal(report.providerCompletion, 'completed');
  assert.equal(report.outputTokens, 11);
  assert.equal(report.chunks, 1);
  assert.equal(report.outputBytes, Buffer.byteLength('synthetic-output'));
  assert(Number.isFinite(report.firstTextMs));
  assert(report.elapsedMs >= report.firstTextMs);
  assert.doesNotMatch(JSON.stringify(report), /synthetic-output|Escreva uma lista/);
  assert.deepEqual(server.results, { generated: 1, reads: 2, aborted: false });
});

test('cancelamento e revogação locais observam somente o sinal de aborto do transporte', async () => {
  for (const mode of ['cancel', 'revoke']) {
    const server = fixture({ finish: false });
    const report = await validateOllama({ model, mode, transport: server.transport, approve: async () => true });
    assert.equal(report.status, mode === 'cancel' ? 'local-cancelled' : 'local-revoked');
    assert.equal(report.transportAbortSignal, true);
    assert.equal(report.providerCompletion, 'unknown');
    assert.equal(report.outputTokens, null);
    assert(Number.isFinite(report.localStopMs));
    assert.deepEqual(server.results, { generated: 1, reads: 2, aborted: true });
  }
});

test('validação exige modelo local instalado, aprovação e disponibilidade após decisão', async () => {
  const proxy = { ...localModel('proxy-model'), remote_host: 'external' };
  const server = fixture({ inventory: [local, localModel('provider-cloud'), proxy] });
  const missing = await validateOllama({ model: 'proxy-model', transport: server.transport, approve: async () => assert.fail() });
  assert.equal(missing.status, 'model-not-installed');
  const denied = await validateOllama({ model, transport: server.transport, approve: async () => false });
  assert.equal(denied.status, 'not-authorized');
  const inventory = [local];
  const changed = fixture({ inventory });
  const stale = await validateOllama({ model, transport: changed.transport, approve: async () => {
    inventory.length = 0;
    return true;
  } });
  assert.equal(stale.status, 'model-unavailable-after-approval');
  assert.equal(server.results.generated + changed.results.generated, 0);
  const unavailable = await ollamaInventory({ detect: async () => ({ available: false }) });
  assert.equal(unavailable.availability, 'unavailable');
});
