import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

// Adaptador Claude Code do Bridge, com o binário `claude` SIMULADO de tests/fixtures. Nenhuma CLI real, conta ou rede.
const modules = pathToFileURL(resolve('apps/bridge') + '/');
const load = (path: string) => import(new URL(path, modules).href);
const { createClaudeCodeAdapter, claudeCodeModels, minimalEnvironment, resolveClaudeCommand, claudeVersion } = await load('adapters/claude-code.mjs');
const { createLocalAgentSession } = await load('adapters/local-session.mjs');
const { executeRemoteAgent, describeJob } = await load('adapters/remote-agent.mjs');
const { createRegistry } = await load('adapters/registry.mjs');
const { inspectProviders } = await load('providers.mjs');

const simulator = resolve('tests/fixtures/claude-sim.mjs');
type Event = { sequence: number; type: string; text?: string };
const adapterFor = (limits = {}, extra = {}) => createClaudeCodeAdapter({ command: simulator, limits, ...extra });
async function collect(events: AsyncIterable<Event>) {
  const values: Event[] = [];
  for await (const event of events) values.push(event);
  return values;
}
const run = (prompt: string, options: { limits?: object; signal?: AbortSignal; adapter?: ReturnType<typeof adapterFor>; model?: string } = {}) =>
  collect((options.adapter ?? adapterFor(options.limits)).streamText({
    model: options.model ?? 'sonnet', prompt, signal: options.signal ?? new AbortController().signal }));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// O simulador grava os pids (ele e o neto) quando já está rodando: cancelar antes disso encerraria o processo sem nada para conferir.
const started = (file: string) => existsSync(file) && readFileSync(file, 'utf8').split(' ').length === 2;
const gone = async (pid: number) => { for (let i = 0; i < 40 && alive(pid); i++) await new Promise(r => setTimeout(r, 50)); return !alive(pid); };

test('detecta a versão e só lista modelos quando a CLI responde à checagem', async () => {
  const adapter = adapterFor();
  assert.deepEqual(await adapter.detect(), { available: true, version: '2.1.0', capabilities: adapter.capabilities });
  assert.deepEqual(await adapter.models(), [...claudeCodeModels]);
  const absent = createClaudeCodeAdapter({ command: join(tmpdir(), 'nao-existe-claude') });
  assert.equal((await absent.detect()).available, false);
  assert.deepEqual(await absent.models(), []);
  await assert.rejects(() => run('MODE:ok', { adapter: absent }), /checagem de versão/);
  assert.equal(claudeVersion('2.1.0 (Claude Code)'), '2.1.0');
  assert.equal(claudeVersion('banner suspeito\n2.1.0'), null);
});

test('stream-json vira eventos de texto e conclusão, sem repetir a sequência', async () => {
  const events = await run('MODE:ok');
  assert.deepEqual(events.map(({ sequence, type }) => [sequence, type]), [[1, 'text'], [2, 'completed']]);
  assert.equal(events[0].text, 'Olá, mundo!');
  const fallback = await run('MODE:fallback');
  assert.equal(fallback[0].text, 'Resposta sem deltas');
});

test('sem ferramentas: flags, diretório vazio, ambiente mínimo e prompt só pela entrada padrão', async () => {
  const environment = {
    PATH: process.env.PATH, HOME: '/tmp/home-sintetico', TALKBYTE_TOKEN: 'segredo-talkbyte', ANTHROPIC_API_KEY: 'chave-api',
    ANTHROPIC_AUTH_TOKEN: 'token', GITHUB_TOKEN: 'gh', DATABASE_URL: 'postgres://x', HTTPS_PROXY: 'http://proxy.test:3128'
  };
  const [event] = await run('MODE:inspect --perigoso `id` $(id)', { adapter: adapterFor({}, { environment }) });
  const seen = JSON.parse(event.text ?? '{}');
  assert.deepEqual(seen.entries, [], 'diretório de trabalho vazio');
  assert.match(seen.cwd, /talkbyte-claude-/);
  assert.equal(seen.args.includes('MODE:inspect'), false, 'o prompt nunca vai para os argumentos');
  assert.deepEqual(seen.args.slice(0, 4), ['-p', '--output-format', 'stream-json', '--verbose']);
  assert.equal(seen.args[seen.args.indexOf('--tools') + 1], '', 'todas as ferramentas desligadas');
  for (const flag of ['--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence', '--disallowedTools']) assert(seen.args.includes(flag), flag);
  assert.equal(seen.args[seen.args.indexOf('--max-turns') + 1], '1');
  assert.equal(seen.args[seen.args.indexOf('--model') + 1], 'sonnet');
  for (const key of ['TALKBYTE_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'GITHUB_TOKEN', 'DATABASE_URL']) assert.equal(seen.env.includes(key), false, key);
  assert(seen.env.includes('HOME') && seen.env.includes('PATH') && seen.env.includes('HTTPS_PROXY'));
  assert.equal(Object.keys(minimalEnvironment({ TALKBYTE_X: '1', ANTHROPIC_API_KEY: 'k', PATH: '/bin' })).includes('TALKBYTE_X'), false);
  const [fallbackModel] = await run('MODE:inspect', { model: 'default' });
  assert.equal(JSON.parse(fallbackModel.text ?? '{}').args.includes('--model'), false);
});

test('o diretório temporário é removido e modelo, prompt e caminho inválidos são recusados', async () => {
  const root = await mkdtemp(join(tmpdir(), 'talkbyte-claude-root-'));
  try {
    await run('MODE:ok', { adapter: adapterFor({}, { workRoot: root }) });
    await run('MODE:error', { adapter: adapterFor({}, { workRoot: root }) }).catch(() => {});
    assert.deepEqual(await readdir(root), []);
  } finally { await rm(root, { recursive: true, force: true }); }
  for (const model of ['opus; rm -rf /', '--dangerously-skip-permissions', '', 'gpt', 'SONNET']) {
    await assert.rejects(() => run('MODE:ok', { model }), /inválida/);
  }
  await assert.rejects(() => run('   '), /inválida/);
  await assert.rejects(() => run('x'.repeat(4097)), /inválida/);
  assert.throws(() => resolveClaudeCommand({ TALKBYTE_CLAUDE_BIN: 'relativo/claude' }));
  assert.throws(() => resolveClaudeCommand({ TALKBYTE_CLAUDE_BIN: 'C:\\x\\claude.cmd'.replace('C:\\', '/') + '' }));
  assert.equal(resolveClaudeCommand({}), 'claude');
  assert.equal(resolveClaudeCommand({ TALKBYTE_CLAUDE_BIN: simulator }), simulator);
});

test('erros do provedor viram códigos fixos, sem repetir texto privado', async () => {
  const cases: [string, string, RegExp][] = [
    ['MODE:auth', 'auth', /não está logado/], ['MODE:error', 'provider', /recusou ou falhou/],
    ['MODE:tools', 'tools', /anunciou ferramentas/], ['MODE:tooluse', 'tools', /pediu uma ferramenta/],
    ['MODE:otherid', 'protocol', /inválida/], ['MODE:badjson', 'protocol', /inválida/], ['MODE:silent', 'protocol', /sem confirmação/]
  ];
  for (const [prompt, code, message] of cases) {
    const error = await run(prompt).then(() => undefined, (failure: Error & { code?: string }) => failure);
    assert.equal(error?.code, code, prompt);
    assert.match(String(error?.message), message);
    assert.doesNotMatch(String(error?.message), /segredo-do-provedor|Invalid API key|parcial/);
  }
});

test('limites de saída: texto, linha e quantidade de frames encerram o processo', async () => {
  await assert.rejects(() => run('MODE:huge'), (error: Error & { code?: string }) => error.code === 'limit');
  await assert.rejects(() => run('MODE:hugeline'), (error: Error & { code?: string }) => error.code === 'limit');
  await assert.rejects(() => run('MODE:flood', { limits: { frames: 100 } }), (error: Error & { code?: string }) => error.code === 'limit');
  await assert.rejects(() => run('MODE:huge', { limits: { outputBytes: 20_000 } }), (error: Error & { code?: string }) => error.code === 'limit');
  assert.equal((await run('MODE:flood')).at(-1)?.type, 'completed', '3000 deltas pequenos cabem e viram poucos eventos');
});

test('tempo limite mata o processo e o neto, e falha sem fingir cancelamento', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'talkbyte-sim-'));
  try {
    const file = join(folder, 'pids');
    const error = await run(`MODE:hang:${file}`, { limits: { timeoutMs: 700 } }).then(() => undefined, (failure: Error) => failure);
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
    const events = adapterFor().streamText({ model: 'haiku', prompt: `MODE:slow:${file}`, signal: controller.signal });
    const waiting = setInterval(() => { if (started(file)) controller.abort(); }, 20);
    const error = await collect(events).then(() => undefined, (failure: Error) => failure);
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
      model: 'sonnet', prompt: `MODE:hang:${file}`, signal: new AbortController().signal,
      beforeSend: async () => { throw new Error('Autorização indisponível.'); } })), /Autorização/);
    await assert.rejects(() => readFile(file), 'a CLI nunca foi iniciada');
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('sessão local: aprovação explícita, uso único e revogação antes do envio', async () => {
  const adapter = adapterFor();
  const scope = { model: 'sonnet', prompt: 'MODE:ok', approved: true, expiresAt: Date.now() + 5000 };
  assert.throws(() => createLocalAgentSession(adapter, { ...scope, approved: false }));
  assert.throws(() => createLocalAgentSession(adapter, { ...scope, expiresAt: 1 }));
  const session = createLocalAgentSession(adapter, scope);
  assert.equal((await collect(session.run())).at(-1)?.type, 'completed');
  await assert.rejects(() => collect(session.run()), /já foi usada/);
  const revoked = createLocalAgentSession(adapter, scope);
  revoked.revoke();
  await assert.rejects(() => collect(revoked.run()));
});

// ---- Protocolo v2 com o adaptador Claude Code (servidor simulado em memória) ----
const job = (extra = {}) => ({ id: '11111111-1111-4111-8111-111111111111', device: 'notebook', operation: 'agent.text.generate', version: 2,
  model: 'sonnet', prompt: 'MODE:ok', expiresAt: Date.now() + 30_000, adapter: 'claude-code', ...extra });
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
const spyAdapter = () => {
  const adapter = adapterFor();
  let started = 0;
  return { adapter: { ...adapter, id: 'claude-code', async *streamText(input: object) { started++; yield* adapter.streamText(input); } }, started: () => started };
};

test('fluxo completo: aprovação, concessão, despacho, consulta e texto, com o provedor marcado no fio', async () => {
  const server = bridgeServer();
  const { adapter, started } = spyAdapter();
  assert.equal(await executeRemoteAgent({ request: server.request, adapter, model: 'sonnet', approve: () => true }), 'completed');
  assert.equal(started(), 1);
  const order = server.calls.map(call => call.fields.action ?? call.endpoint);
  assert.deepEqual(order.slice(0, 5), ['next', 'grant', 'state', 'dispatch', 'state']);
  assert.deepEqual(order.slice(-2), ['text', 'completed']);
  for (const call of server.calls.filter(item => ['next', 'grant', 'dispatch'].includes(item.endpoint))) assert.equal(call.fields.adapter, 'claude-code');
});

test('casos negativos do Bridge: sem aprovação local, estado perdido, concessão recusada e tarefa de outro provedor', async () => {
  for (const [name, options, approve, expected] of [
    ['sem aprovação local', {}, false, 'denied'], ['aprovação não booleana', {}, 'sim', 'denied'],
    ['dispositivo pausado ou revogado depois da aprovação', { state: 'revoked' }, true, 'revoked'],
    ['cancelada antes do despacho', { state: 'cancelling' }, true, 'cancelled'],
    ['concessão recusada pelo servidor (política)', { grantStatus: 409 }, true, 'unavailable'],
    ['despacho recusado (concessão já usada)', { dispatchStatus: 409 }, true, 'unavailable'],
    ['tarefa de outro provedor', { job: job({ adapter: 'ollama' }) }, true, 'throws'],
    ['tarefa sem provedor para o Claude Code', { job: job({ adapter: undefined }) }, true, 'throws'],
    ['modelo trocado', { job: job({ model: 'opus' }) }, true, 'throws']
  ] as const) {
    const server = bridgeServer(options);
    const { adapter, started } = spyAdapter();
    const result = await executeRemoteAgent({ request: server.request, adapter, model: 'sonnet', approve: () => approve }).catch(() => 'throws');
    assert.equal(result, expected, name);
    assert.equal(started(), 0, `${name}: a CLI não pode ser iniciada`);
  }
});

test('concessão de uso único: o Bridge não repete o despacho de uma sessão', async () => {
  const server = bridgeServer();
  const { adapter } = spyAdapter();
  const first = await executeRemoteAgent({ request: server.request, adapter, model: 'sonnet', approve: () => true });
  assert.equal(first, 'completed');
  const local = createLocalAgentSession(adapter, { model: 'sonnet', prompt: 'MODE:ok', approved: true, expiresAt: Date.now() + 5000 });
  await collect(local.run());
  await assert.rejects(() => collect(local.run()), /já foi usada/);
});

test('falha da CLI informa só o código fixo ao terminal local e marca a sessão como falha', async () => {
  const server = bridgeServer({ job: job({ prompt: 'MODE:auth' }) });
  const { adapter } = spyAdapter();
  const reports: string[] = [];
  const result = await executeRemoteAgent({ request: server.request, adapter, model: 'sonnet', approve: () => true, report: (code: string, message: string) => reports.push(code + ':' + message) });
  assert.equal(result, 'failed');
  assert(server.calls.some(call => call.fields.action === 'failed'));
  assert.deepEqual(reports, ['auth:O Claude Code não está logado. Execute claude e use /login.']);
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
    const result = await executeRemoteAgent({ request, adapter: adapterFor(), model: 'sonnet', approve: () => true });
    assert.equal(result, 'cancelled');
    assert(server.calls.some(call => call.fields.action === 'cancelled'));
    const [pid, grandchild] = (await readFile(file, 'utf8')).split(' ').map(Number);
    assert(await gone(pid), 'processo encerrado');
    assert(await gone(grandchild), 'processo filho encerrado');
    const timedOut = bridgeServer({ job: job({ prompt: `MODE:hang:${join(folder, 'p2')}` }) });
    const outcome = await executeRemoteAgent({ request: timedOut.request, adapter: adapterFor({ timeoutMs: 600 }), model: 'sonnet', approve: () => true });
    assert.equal(outcome, 'failed');
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('o texto da aprovação mostra o adaptador, o prompt escapado e os limites reais', () => {
  const adapter = adapterFor();
  const text = describeJob(job({ prompt: 'oi\u001b[31m' }), 'sonnet', adapter.describe);
  assert.match(text, /Claude Code \(CLI na sua conta\)/);
  assert.match(text, /Sem ferramentas, sem arquivos/);
  assert.doesNotMatch(text, /\u001b/);
  assert.match(describeJob(job(), 'm'), /Ollama · agent\.text\.generate/);
});

test('registro e catálogo: só anunciam o Claude Code com a CLI viva, e só ele recebe execução além do Ollama', async () => {
  const live = await createRegistry([{ id: 'claude-code', create: () => adapterFor() }]).connect('claude-code', 'opus');
  assert.equal(live.execution?.id, 'claude-code');
  await assert.rejects(createRegistry([{ id: 'claude-code', create: () => createClaudeCodeAdapter({ command: join(tmpdir(), 'ausente') }) }]).connect('claude-code', 'opus'), /indisponível/);
  await assert.rejects(createRegistry([{ id: 'claude-code', create: () => adapterFor() }]).connect('claude-code', 'modelo-inventado'), /indisponível/);
  const impostor = await createRegistry([{ id: 'cursor', create: () => ({ ...adapterFor(), id: 'cursor' }) }]).connect('cursor', 'sonnet');
  assert.equal(impostor.execution, undefined);
  const disguised = await createRegistry([{ id: 'claude-code', create: () => ({ ...adapterFor(), id: 'ollama' }) }]).connect('claude-code', 'sonnet');
  assert.equal(disguised.execution, undefined, 'o adaptador precisa declarar o id registrado');
  const ollama = { detect: async () => ({ available: false }), models: async () => [] };
  const installed = (await inspectProviders({ ollama, inspectVersion: async (provider: { id: string }) => provider.id === 'claude-code' ? '2.1.0' : (() => { throw new Error('x'); })() })).providers.find((item: { id: string }) => item.id === 'claude-code');
  assert.equal(installed.availability, 'installed');
  assert.deepEqual(installed.operations, ['agent.text.generate']);
  assert.equal(installed.cancellation, 'process-kill');
  assert(installed.restrictions.includes('verified-with-simulated-binary'));
  const missing = (await inspectProviders({ ollama, inspectVersion: async () => { throw new Error('x'); } })).providers.find((item: { id: string }) => item.id === 'claude-code');
  assert.deepEqual([missing.availability, missing.operations, missing.capabilities], ['unavailable', [], []]);
});
