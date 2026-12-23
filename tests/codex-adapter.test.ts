import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

// Adaptador Codex do Bridge (App Server por stdio), com o binário `codex` SIMULADO de tests/fixtures. Nenhuma CLI real, conta ou rede.
const modules = pathToFileURL(resolve('apps/bridge') + '/');
const load = (path: string) => import(new URL(path, modules).href);
const { createCodexAdapter, codexModels, minimalCodexEnvironment, resolveCodexCommand, codexVersion } = await load('adapters/codex.mjs');
const { createLocalAgentSession } = await load('adapters/local-session.mjs');
const { executeRemoteAgent, describeJob } = await load('adapters/remote-agent.mjs');
const { createRegistry } = await load('adapters/registry.mjs');
const { inspectProviders } = await load('providers.mjs');

const simulator = resolve('tests/fixtures/codex-sim.mjs');
type Event = { sequence: number; type: string; text?: string };
type Failure = Error & { code?: string };
const adapterFor = (limits = {}, extra = {}) => createCodexAdapter({ command: simulator, limits, ...extra });
async function collect(events: AsyncIterable<Event>) {
  const values: Event[] = [];
  for await (const event of events) values.push(event);
  return values;
}
const run = (prompt: string, options: { limits?: object; signal?: AbortSignal; adapter?: ReturnType<typeof adapterFor>; model?: string } = {}) =>
  collect((options.adapter ?? adapterFor(options.limits)).streamText({
    model: options.model ?? 'default', prompt, signal: options.signal ?? new AbortController().signal }));
const failed = (promise: Promise<unknown>) => promise.then(() => undefined, (error: Failure) => error);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// O simulador grava os pids (ele e o neto) quando já está rodando: cancelar antes disso encerraria o processo sem nada para conferir.
const started = (file: string) => existsSync(file) && readFileSync(file, 'utf8').split(' ').length === 2;
const gone = async (pid: number) => { for (let i = 0; i < 40 && alive(pid); i++) await new Promise(r => setTimeout(r, 50)); return !alive(pid); };

test('detecta a versão e só lista modelos quando a CLI responde à checagem', async () => {
  const adapter = adapterFor();
  assert.deepEqual(await adapter.detect(), { available: true, version: '0.172.0', capabilities: adapter.capabilities });
  assert.deepEqual(await adapter.models(), ['default']);
  assert.deepEqual(codexModels({ TALKBYTE_CODEX_MODELS: 'gpt-a, gpt-b;rm,--x,default,gpt-a' }), ['default', 'gpt-a']);
  const absent = createCodexAdapter({ command: join(tmpdir(), 'nao-existe-codex') });
  assert.equal((await absent.detect()).available, false);
  assert.deepEqual(await absent.models(), []);
  await assert.rejects(() => run('MODE:ok', { adapter: absent }), /checagem de versão/);
  assert.equal(codexVersion('codex-cli 0.172.0-alpha.2'), '0.172.0-alpha.2');
  assert.equal(codexVersion('banner suspeito\n0.172.0'), null);
  assert.equal(adapter.capabilities.tools, false);
});

test('App Server vira eventos de texto e conclusão, com a negociação e o turno na ordem certa', async () => {
  const events = await run('MODE:ok');
  assert.deepEqual(events.map(({ sequence, type }) => [sequence, type]), [[1, 'text'], [2, 'completed']]);
  assert.equal(events[0].text, 'Olá, mundo!');
  assert.equal((await run('MODE:fallback'))[0].text, 'Resposta sem deltas');
  assert.equal((await run('MODE:retry'))[0].text, 'depois da nova tentativa', 'erro com nova tentativa automática não falha');
});

test('sem ferramentas: sandbox, aprovação nunca, diretório vazio, ambiente mínimo e prompt só no JSON-RPC', async () => {
  const environment = {
    PATH: process.env.PATH, HOME: '/tmp/home-sintetico', CODEX_HOME: '/tmp/codex-sintetico', TALKBYTE_TOKEN: 'segredo-talkbyte',
    OPENAI_API_KEY: 'chave-api', GITHUB_TOKEN: 'gh', DATABASE_URL: 'postgres://x', HTTPS_PROXY: 'http://proxy.test:3128'
  };
  const [event] = await run('MODE:inspect --perigoso `id` $(id)', { adapter: adapterFor({}, { environment }), model: 'default' });
  const seen = JSON.parse(event.text ?? '{}');
  assert.deepEqual(seen.entries, [], 'diretório de trabalho vazio');
  assert.match(seen.cwd, /talkbyte-codex-/);
  assert.deepEqual(seen.args, ['app-server', '--listen', 'stdio://'], 'o prompt nunca vai para os argumentos');
  assert.equal(seen.thread.sandbox, 'read-only');
  assert.equal(seen.thread.approvalPolicy, 'untrusted');
  assert.equal(seen.thread.ephemeral, true);
  assert.equal(seen.thread.cwd, seen.cwd);
  assert.equal(seen.turn.approvalPolicy, 'untrusted');
  assert.deepEqual(seen.turn.sandboxPolicy, { type: 'readOnly' });
  assert.equal('model' in seen.thread || 'model' in seen.turn, false, 'default não envia modelo');
  assert.match(seen.turn.input[0].text, /^MODE:inspect/);
  for (const key of ['TALKBYTE_TOKEN', 'OPENAI_API_KEY', 'GITHUB_TOKEN', 'DATABASE_URL']) assert.equal(seen.env.includes(key), false, key);
  assert(['HOME', 'PATH', 'HTTPS_PROXY', 'CODEX_HOME'].every(key => seen.env.includes(key)));
  assert.equal(Object.keys(minimalCodexEnvironment({ TALKBYTE_X: '1', OPENAI_API_KEY: 'k', PATH: '/bin' })).includes('TALKBYTE_X'), false);
  const [named] = await run('MODE:inspect', { adapter: adapterFor({}, { environment: { ...environment, TALKBYTE_CODEX_MODELS: 'gpt-a' } }), model: 'gpt-a' });
  const sent = JSON.parse(named.text ?? '{}');
  assert.equal(sent.thread.model, 'gpt-a');
  assert.equal(sent.turn.model, 'gpt-a');
});

test('o diretório temporário é removido e modelo, prompt e caminho inválidos são recusados', async () => {
  const root = await mkdtemp(join(tmpdir(), 'talkbyte-codex-root-'));
  try {
    await run('MODE:ok', { adapter: adapterFor({}, { workRoot: root }) });
    await run('MODE:error', { adapter: adapterFor({}, { workRoot: root }) }).catch(() => {});
    await run('MODE:approval', { adapter: adapterFor({}, { workRoot: root }) }).catch(() => {});
    assert.deepEqual(await readdir(root), []);
  } finally { await rm(root, { recursive: true, force: true }); }
  for (const model of ['gpt-5; rm -rf /', '--dangerously-bypass', '', 'sonnet', 'DEFAULT']) {
    await assert.rejects(() => run('MODE:ok', { model }), /inválida/);
  }
  await assert.rejects(() => run('   '), /inválida/);
  await assert.rejects(() => run('x'.repeat(4097)), /inválida/);
  assert.throws(() => resolveCodexCommand({ TALKBYTE_CODEX_BIN: 'relativo/codex' }));
  assert.throws(() => resolveCodexCommand({ TALKBYTE_CODEX_BIN: '/x/codex.cmd' }));
  assert.throws(() => resolveCodexCommand({ TALKBYTE_CODEX_BIN: '/x/codex.BAT' }));
  assert.throws(() => resolveCodexCommand({ TALKBYTE_CODEX_BIN: '/x/codex.ps1' }));
  assert.equal(resolveCodexCommand({}), 'codex');
  assert.equal(resolveCodexCommand({ TALKBYTE_CODEX_BIN: simulator }), simulator);
});

test('pedido de aprovação de comando ou patch é NEGADO e a sessão falha fechada, sem texto vazado', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'talkbyte-sim-'));
  try {
    for (const [mode, decision] of [['approval', { decision: 'decline' }], ['patch', { decision: 'decline' }]] as const) {
      const file = join(folder, mode);
      const events: Event[] = [];
      const error = await failed((async () => { for await (const event of adapterFor().streamText({
        model: 'default', prompt: `MODE:${mode}:${file}`, signal: new AbortController().signal })) events.push(event); })());
      assert.equal(error?.code, 'tools', mode);
      assert.match(String(error?.message), /negado/);
      assert.deepEqual(events, [], 'nada do que viria depois da negação chega ao usuário');
      assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).result, decision, 'o Codex recebeu a negação');
    }
    const input = await failed(run(`MODE:userinput:${join(folder, 'u')}`));
    assert.equal(input?.code, 'tools');
    assert.equal(JSON.parse(await readFile(join(folder, 'u'), 'utf8')).error.code, -32601, 'pedido desconhecido do servidor é recusado');
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('item que não é texto (comando, ferramenta MCP) também falha fechada', async () => {
  for (const mode of ['commanditem', 'mcpitem']) {
    const events: Event[] = [];
    const error = await failed((async () => { for await (const event of adapterFor().streamText({
      model: 'default', prompt: `MODE:${mode}`, signal: new AbortController().signal })) events.push(event); })());
    assert.equal(error?.code, 'tools', mode);
    assert.deepEqual(events, []);
  }
});

test('item/started de comando sem pedido de aprovação mata o processo e o neto na hora, sem esperar a conclusão', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'talkbyte-sim-'));
  try {
    const file = join(folder, 'pids');
    const started = Date.now();
    const error = await failed(run(`MODE:startedkill:${file}`));
    assert.equal(error?.code, 'tools');
    assert(Date.now() - started < 2500, 'falhou logo, sem esperar o tempo limite');
    const [pid, grandchild] = (await readFile(file, 'utf8')).split(' ').map(Number);
    assert.equal(alive(pid), false, 'processo já encerrado quando o erro foi lançado');
    assert(await gone(grandchild), 'processo filho encerrado');
    assert.equal((await failed(run('MODE:searchitem')))?.code, 'tools', 'busca na web e patch também');
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('erros do provedor viram códigos fixos, sem repetir texto privado', async () => {
  const cases: [string, string, RegExp][] = [
    ['MODE:auth', 'auth', /não está logado/], ['MODE:ratelimit', 'rate_limit', /limite de uso/], ['MODE:error', 'provider', /recusou ou falhou/],
    ['MODE:interrupted', 'provider', /recusou ou falhou/],
    ['MODE:otherthread', 'protocol', /inválida/], ['MODE:badjson', 'protocol', /inválida/], ['MODE:silent', 'protocol', /sem confirmação/]
  ];
  for (const [prompt, code, message] of cases) {
    const error = await failed(run(prompt));
    assert.equal(error?.code, code, prompt);
    assert.match(String(error?.message), message);
    assert.doesNotMatch(String(error?.message), /segredo-do-provedor|Unauthorized|parcial/);
  }
});

test('limites de saída: texto, linha e quantidade de frames encerram o processo', async () => {
  assert.equal((await failed(run('MODE:huge')))?.code, 'limit');
  assert.equal((await failed(run('MODE:hugeline')))?.code, 'limit');
  assert.equal((await failed(run('MODE:flood', { limits: { frames: 100 } })))?.code, 'limit');
  assert.equal((await failed(run('MODE:huge', { limits: { outputBytes: 20_000 } })))?.code, 'limit');
  assert.equal((await run('MODE:flood')).at(-1)?.type, 'completed', '3000 deltas pequenos cabem e viram poucos eventos');
});

test('tempo limite mata o processo e o neto, e falha sem fingir cancelamento', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'talkbyte-sim-'));
  try {
    const file = join(folder, 'pids');
    const error = await failed(run(`MODE:hang:${file}`, { limits: { timeoutMs: 1200 } }));
    assert.equal(error?.name, 'TimeoutError');
    const [pid, grandchild] = (await readFile(file, 'utf8')).split(' ').map(Number);
    assert(await gone(pid), 'processo da CLI encerrado');
    assert(await gone(grandchild), 'processo filho da CLI encerrado');
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('cancelar no meio da geração encerra o processo e lança AbortError só depois de confirmar a saída', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'talkbyte-sim-'));
  try {
    const file = join(folder, 'pids');
    const controller = new AbortController();
    const events = adapterFor().streamText({ model: 'default', prompt: `MODE:slow:${file}`, signal: controller.signal });
    const waiting = setInterval(() => { if (started(file)) controller.abort(); }, 20);
    const error = await failed(collect(events));
    clearInterval(waiting);
    assert.equal(error?.name, 'AbortError');
    const [pid, grandchild] = (await readFile(file, 'utf8')).split(' ').map(Number);
    assert.equal(alive(pid), false, 'o processo já tinha saído quando o erro foi lançado');
    assert(await gone(grandchild));
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('beforeSend corre antes de iniciar o processo e pode impedi-lo', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'talkbyte-sim-'));
  try {
    const file = join(folder, 'pids');
    await assert.rejects(collect(adapterFor().streamText({
      model: 'default', prompt: `MODE:hang:${file}`, signal: new AbortController().signal,
      beforeSend: async () => { throw new Error('Autorização indisponível.'); } })), /Autorização/);
    await assert.rejects(() => readFile(file), 'o App Server nunca foi iniciado');
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('sessão local: aprovação explícita, uso único e revogação antes do envio', async () => {
  const adapter = adapterFor();
  const scope = { model: 'default', prompt: 'MODE:ok', approved: true, expiresAt: Date.now() + 5000 };
  assert.throws(() => createLocalAgentSession(adapter, { ...scope, approved: false }));
  assert.throws(() => createLocalAgentSession(adapter, { ...scope, expiresAt: 1 }));
  const session = createLocalAgentSession(adapter, scope);
  assert.equal((await collect(session.run())).at(-1)?.type, 'completed');
  await assert.rejects(() => collect(session.run()), /já foi usada/);
  const revoked = createLocalAgentSession(adapter, scope);
  revoked.revoke();
  await assert.rejects(() => collect(revoked.run()));
});

// ---- Protocolo v2 com o adaptador Codex (servidor simulado em memória) ----
const job = (extra = {}) => ({ id: '11111111-1111-4111-8111-111111111111', device: 'notebook', operation: 'agent.text.generate', version: 2,
  model: 'default', prompt: 'MODE:ok', expiresAt: Date.now() + 30_000, adapter: 'codex', ...extra });
function bridgeServer(options: { state?: string; job?: object; grantStatus?: number; dispatchStatus?: number } = {}) {
  const calls: { endpoint: string; fields: Record<string, string> }[] = [];
  const request = async (endpoint: string, fields: Record<string, string>) => {
    calls.push({ endpoint, fields });
    if (endpoint === 'next') return Response.json(options.job ?? job());
    if (endpoint === 'grant') return options.grantStatus ? new Response(null, { status: options.grantStatus }) : Response.json({ token: 'x'.repeat(43), expiresAt: Date.now() + 5000 });
    if (endpoint === 'state') return Response.json({ state: options.state ?? 'running' });
    if (endpoint === 'dispatch') return new Response(null, { status: options.dispatchStatus ?? 204 });
    return new Response(null, { status: 204 });
  };
  return { calls, request };
}
const spyAdapter = (limits = {}) => {
  const adapter = adapterFor(limits);
  let started = 0;
  return { adapter: { ...adapter, id: 'codex', async *streamText(input: object) { started++; yield* adapter.streamText(input); } }, started: () => started };
};

test('fluxo completo: aprovação, concessão, despacho, consulta e texto, com o provedor marcado no fio', async () => {
  const server = bridgeServer();
  const { adapter, started } = spyAdapter();
  assert.equal(await executeRemoteAgent({ request: server.request, adapter, model: 'default', approve: () => true }), 'completed');
  assert.equal(started(), 1);
  const order = server.calls.map(call => call.fields.action ?? call.endpoint);
  assert.deepEqual(order.slice(0, 5), ['next', 'grant', 'state', 'dispatch', 'state']);
  assert.deepEqual(order.slice(-2), ['text', 'completed']);
  for (const call of server.calls.filter(item => ['next', 'grant', 'dispatch'].includes(item.endpoint))) assert.equal(call.fields.adapter, 'codex');
});

test('casos negativos do Bridge: sem aprovação local, estado perdido, concessão recusada e tarefa de outro provedor', async () => {
  for (const [name, options, approve, expected] of [
    ['sem aprovação local', {}, false, 'denied'], ['aprovação não booleana', {}, 'sim', 'denied'],
    ['dispositivo pausado ou revogado depois da aprovação', { state: 'revoked' }, true, 'revoked'],
    ['cancelada antes do despacho', { state: 'cancelling' }, true, 'cancelled'],
    ['concessão recusada pelo servidor (política)', { grantStatus: 409 }, true, 'unavailable'],
    ['despacho recusado (concessão já usada)', { dispatchStatus: 409 }, true, 'unavailable'],
    ['tarefa do Ollama para o Codex', { job: job({ adapter: 'ollama' }) }, true, 'throws'],
    ['tarefa do Claude Code para o Codex', { job: job({ adapter: 'claude-code' }) }, true, 'throws'],
    ['tarefa sem provedor para o Codex', { job: job({ adapter: undefined }) }, true, 'throws'],
    ['modelo trocado', { job: job({ model: 'gpt-a' }) }, true, 'throws']
  ] as const) {
    const server = bridgeServer(options);
    const { adapter, started } = spyAdapter();
    const result = await executeRemoteAgent({ request: server.request, adapter, model: 'default', approve: () => approve }).catch(() => 'throws');
    assert.equal(result, expected, name);
    assert.equal(started(), 0, `${name}: a CLI não pode ser iniciada`);
  }
});

test('o Bridge do Ollama e o do Claude Code recusam a tarefa do Codex', async () => {
  for (const id of ['ollama', 'claude-code']) {
    const { adapter, started } = spyAdapter();
    const result = await executeRemoteAgent({ request: bridgeServer().request, adapter: { ...adapter, id }, model: 'default', approve: () => true }).catch(() => 'throws');
    assert.equal(result, 'throws', id);
    assert.equal(started(), 0);
  }
});

test('falha da CLI informa só o código fixo ao terminal local e marca a sessão como falha', async () => {
  const server = bridgeServer({ job: job({ prompt: 'MODE:auth' }) });
  const { adapter } = spyAdapter();
  const reports: string[] = [];
  const result = await executeRemoteAgent({ request: server.request, adapter, model: 'default', approve: () => true, report: (code: string, message: string) => reports.push(code + ':' + message) });
  assert.equal(result, 'failed');
  assert(server.calls.some(call => call.fields.action === 'failed'));
  assert.deepEqual(reports, ['auth:O Codex não está logado. Execute codex e entre com a sua conta.']);
});

test('pedido de comando pelo Codex termina a sessão do Bridge como falha, sem enviar texto', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'talkbyte-sim-'));
  try {
    const server = bridgeServer({ job: job({ prompt: `MODE:approval:${join(folder, 'a')}` }) });
    const { adapter } = spyAdapter();
    const reports: string[] = [];
    assert.equal(await executeRemoteAgent({ request: server.request, adapter, model: 'default', approve: () => true, report: (code: string) => reports.push(code) }), 'failed');
    assert.deepEqual(reports, ['tools']);
    assert.equal(server.calls.some(call => call.fields.action === 'text'), false);
    assert.equal(server.calls.some(call => call.fields.action === 'completed'), false);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('cancelar durante a geração informa cancelamento com o processo encerrado; timeout vira falha', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'talkbyte-sim-'));
  try {
    const file = join(folder, 'pids');
    const server = bridgeServer({ job: job({ prompt: `MODE:slow:${file}` }) });
    const request = async (endpoint: string, fields: Record<string, string>) => {
      if (endpoint === 'state' && started(file)) { server.calls.push({ endpoint, fields }); return Response.json({ state: 'cancelling' }); }
      return server.request(endpoint, fields);
    };
    const result = await executeRemoteAgent({ request, adapter: spyAdapter().adapter, model: 'default', approve: () => true });
    assert.equal(result, 'cancelled');
    assert(server.calls.some(call => call.fields.action === 'cancelled'));
    const [pid, grandchild] = (await readFile(file, 'utf8')).split(' ').map(Number);
    assert(await gone(pid), 'processo encerrado');
    assert(await gone(grandchild), 'processo filho encerrado');
    const timedOut = bridgeServer({ job: job({ prompt: `MODE:hang:${join(folder, 'p2')}` }) });
    const outcome = await executeRemoteAgent({ request: timedOut.request, adapter: spyAdapter({ timeoutMs: 1200 }).adapter, model: 'default', approve: () => true });
    assert.equal(outcome, 'failed');
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('cancelamento sem confirmação do processo é informado como cancelled_unconfirmed', async () => {
  const server = bridgeServer({ job: job({ prompt: 'MODE:ok' }), state: 'running' });
  let slow = 0;
  const request = async (endpoint: string, fields: Record<string, string>) => {
    if (endpoint === 'state' && ++slow > 3) { server.calls.push({ endpoint, fields }); return Response.json({ state: 'cancelling' }); }
    return server.request(endpoint, fields);
  };
  // Adaptador que falha sem comprovar a parada (como o `unconfirmed` do kill sem saída observada).
  const adapter = { id: 'codex', async *streamText() {
    yield { sequence: 1, type: 'text', text: 'a' };
    await new Promise(resolve => setTimeout(resolve, 700));
    throw Object.assign(new Error('O processo do Codex não confirmou o encerramento.'), { code: 'unconfirmed' });
  } };
  const result = await executeRemoteAgent({ request, adapter, model: 'default', approve: () => true });
  assert.equal(result, 'cancelled');
  assert(server.calls.some(call => call.fields.action === 'cancelled_unconfirmed'), 'sem prova de parada, o estado honesto é cancelled_unconfirmed');
});

test('o texto da aprovação mostra o adaptador, o prompt escapado e os limites reais', () => {
  const adapter = adapterFor();
  const text = describeJob(job({ prompt: 'oi\u001b[31m' }), 'default', adapter.describe);
  assert.match(text, /Codex \(CLI na sua conta\)/);
  assert.match(text, /somente leitura, sem comandos/);
  assert.doesNotMatch(text, /\u001b/);
});

test('registro e catálogo: só anunciam o Codex com a CLI viva, e só ele recebe a execução do Codex', async () => {
  const live = await createRegistry([{ id: 'codex', create: () => adapterFor() }]).connect('codex', 'default');
  assert.equal(live.execution?.id, 'codex');
  await assert.rejects(createRegistry([{ id: 'codex', create: () => createCodexAdapter({ command: join(tmpdir(), 'ausente') }) }]).connect('codex', 'default'), /indisponível/);
  await assert.rejects(createRegistry([{ id: 'codex', create: () => adapterFor() }]).connect('codex', 'modelo-inventado'), /indisponível/);
  const disguised = await createRegistry([{ id: 'codex', create: () => ({ ...adapterFor(), id: 'ollama' }) }]).connect('codex', 'default');
  assert.equal(disguised.execution, undefined, 'o adaptador precisa declarar o id registrado');
  const impostor = await createRegistry([{ id: 'cursor', create: () => ({ ...adapterFor(), id: 'cursor' }) }]).connect('cursor', 'default');
  assert.equal(impostor.execution, undefined);
  const ollama = { detect: async () => ({ available: false }), models: async () => [] };
  const find = (list: { providers: { id: string }[] }) => list.providers.find(item => item.id === 'codex') as unknown as Record<string, unknown> & { restrictions: string[] };
  const installed = find(await inspectProviders({ ollama, inspectVersion: async (provider: { id: string }) => provider.id === 'codex' ? '0.172.0' : (() => { throw new Error('x'); })() }));
  assert.equal(installed.availability, 'installed');
  assert.deepEqual(installed.operations, ['agent.text.generate']);
  assert.equal(installed.cancellation, 'process-kill');
  assert(installed.restrictions.includes('verified-with-simulated-binary') && installed.restrictions.includes('approvals-denied'));
  const missing = find(await inspectProviders({ ollama, inspectVersion: async () => { throw new Error('x'); } }));
  assert.deepEqual([missing.availability, missing.operations, missing.capabilities], ['unavailable', [], []]);
});
