import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

const localModule = (path: string) => pathToFileURL(resolve('apps/bridge', path)).href;
const { inspectProviders } = await import(localModule('providers.mjs'));
const { createCodexHandshake } = await import(localModule('adapters/codex-contract.mjs'));
const { createClaudeOutputContract } = await import(localModule('adapters/claude-contract.mjs'));

test('o registro separa modelos listados, CLI instalada, provedor indisponível e nuvem pendente', async () => {
  const { providers } = await inspectProviders({
    ollama: { detect: async () => ({ available: true, version: '0.13.2' }), models: async () => ['local:latest', 'local:latest'] },
    inspectVersion: async (provider: { id: string }) => {
      if (provider.id === 'codex') return '0.172.0-alpha.2';
      throw new Error('synthetic-sensitive-error');
    }
  });
  const [ollama, codex, claude, cloud] = providers;
  assert.equal(ollama.availability, 'local-models-listed');
  assert.deepEqual(ollama.models, ['local:latest']);
  assert.deepEqual(ollama.operations, ['agent.text.generate']);
  assert.equal(ollama.cancellation, 'transport-only');
  assert.equal(codex.availability, 'installed');
  assert.equal(codex.authentication, 'unchecked');
  assert.deepEqual(codex.operations, ['agent.text.generate'], 'Codex executa texto desde a migração 1066 (binário simulado)');
  assert.equal(codex.cancellation, 'process-kill');
  assert.equal(claude.availability, 'unavailable');
  assert.equal(cloud.availability, 'not-configured');
  assert.doesNotMatch(JSON.stringify(providers), /synthetic-sensitive-error/);
});

test('a presença do Ollama não anuncia geração sem uma lista válida de modelos', async () => {
  const probe = (models: () => Promise<string[]>) => inspectProviders({
    ollama: { detect: async () => ({ available: true, version: '0.13.2' }), models },
    inspectVersion: async () => 'suspect output'
  });
  const absent = (await probe(async () => [])).providers[0];
  assert.equal(absent.availability, 'no-local-models');
  assert.deepEqual(absent.operations, []);
  const failed = (await probe(async () => { throw new Error('unavailable'); })).providers[0];
  assert.equal(failed.availability, 'model-list-unavailable');
  assert.deepEqual(failed.operations, []);
});

test('o contrato Codex correlaciona a inicialização, limita o frame e omite caminhos privados', () => {
  const create = () => createCodexHandshake({ id: 7, clientVersion: '0.1.0' });
  const frame = JSON.stringify({
    id: 7, result: { userAgent: 'synthetic UA', codexHome: '/synthetic/path', platformFamily: 'unix', platformOs: 'linux' }
  });
  const handshake = create();
  assert.equal(handshake.request.method, 'initialize');
  assert.deepEqual(handshake.request.params.capabilities, { experimentalApi: false });
  assert.deepEqual(handshake.receive(frame), {
    status: 'contract-only', platformFamily: 'unix', platformOs: 'linux', notification: { method: 'initialized' }
  });
  assert.deepEqual(handshake.receive(frame), { status: 'closed' });
  assert.deepEqual(create().receive(frame.replace('"id":7', '"id":8')), { status: 'unexpected-response' });
  assert.deepEqual(create().receive('{"id":7,"method":"item/commandExecution/requestApproval"}'), { status: 'unexpected-response' });
  assert.deepEqual(create().receive('{"id":7,"result":{}}'), { status: 'incompatible-response' });
  assert.deepEqual(create().receive('x'.repeat(16_385)), { status: 'invalid-response' });
  assert.deepEqual(create().receive('{"id":7,"error":{"code":-32603,"message":"synthetic-private-detail"}}'),
    { status: 'provider-refused', code: -32603 });
  assert.throws(() => createCodexHandshake({ id: 0, clientVersion: '0.1.0' }));
});

test('o contrato Claude aceita texto correlacionado e rejeita duplicações, ferramentas e excesso de saída', () => {
  const text = (uuid: string, value = 'sample', session_id = 'session-1') => ({
    uuid, session_id, type: 'stream_event', parent_tool_use_id: null,
    event: { type: 'content_block_delta', delta: { type: 'text_delta', text: value } }
  });
  const contract = createClaudeOutputContract('session-1');
  assert.deepEqual(contract.accept(text('frame-1', 'cross-session', 'session-2')), { status: 'invalid-frame' });
  assert.deepEqual(contract.accept(text('frame-1')), { status: 'text', text: 'sample', sequence: 1 });
  assert.deepEqual(contract.accept(text('frame-1')), { status: 'duplicate' });
  assert.deepEqual(contract.accept({ ...text('frame-2'), parent_tool_use_id: 'tool-1' }), { status: 'ignored' });
  assert.deepEqual(contract.accept({
    session_id: 'session-1', uuid: 'frame-3', type: 'result', subtype: 'success', is_error: false, result: 'duplicated output'
  }), { status: 'completed', sequence: 2 });
  assert.deepEqual(contract.accept(text('frame-4')), { status: 'closed' });

  const overflow = createClaudeOutputContract('session-1');
  assert.deepEqual(overflow.accept(text('over', 'é'.repeat(32_769))), { status: 'output-limit' });
  assert.deepEqual(overflow.accept(text('after')), { status: 'closed' });
  const failed = createClaudeOutputContract('session-1');
  assert.deepEqual(failed.accept({
    session_id: 'session-1', uuid: 'error-1', type: 'result', subtype: 'error_during_execution', is_error: true,
    errors: ['synthetic-private-detail']
  }), { status: 'provider-error', sequence: 1 });
});
