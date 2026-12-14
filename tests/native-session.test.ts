import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { insertWorkspace } from '../apps/web/src/workspaces.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { announce, manageConnection } from '../apps/web/src/agent-connections.ts';
import { parseVerifiedNative } from '../apps/web/src/verified-relays.ts';

// Synthetic ids, temporary directories and fake CLIs only. No real provider is started.
const load = (file: string) => import(new URL('../apps/bridge/' + file, import.meta.url).href);
const { executeRemoteAgent } = await load('adapters/remote-agent.mjs');
const { createClaudeAdapter } = await load('adapters/claude-code.mjs');
const { createCodexAdapter } = await load('adapters/codex.mjs');
const { nativeSessions } = await load('native-sessions.mjs');

const temp = (name: string) => mkdtemp(join(tmpdir(), 'tb-' + name + '-'));
const ok = () => new Response(null, { status: 204 });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function dies(pid: number, within = 3000) {
  const start = Date.now();
  while (Date.now() - start < within) { if (!alive(pid)) return true; await sleep(25); }
  return false;
}

// ---- Fake CLIs -----------------------------------------------------------------------------------

const claudeScript = (log: string) => `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), cp = require('node:child_process');
const LOG = ${JSON.stringify(log)};
const args = process.argv.slice(2);
const n = fs.readdirSync(LOG).filter(f => f.startsWith('claude-')).length;
fs.writeFileSync(path.join(LOG, 'claude-' + n + '.json'), JSON.stringify(args));
fs.writeFileSync(path.join(LOG, 'pid-' + n + '.txt'), String(process.pid));
let mode = 'normal';
try { mode = fs.readFileSync(path.join(LOG, 'mode.txt'), 'utf8').trim(); } catch {}
const i = args.indexOf('--resume');
const sid = mode === 'wrongsid' ? crypto.randomUUID() : i >= 0 ? args[i + 1] : crypto.randomUUID();
const out = v => process.stdout.write(JSON.stringify(v) + '\\n');
const text = (u, t) => out({ type: 'stream_event', session_id: sid, uuid: u, parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } } });
const init = () => out({ type: 'system', subtype: 'init', session_id: sid, tools: [] });
const result = u => out({ type: 'result', session_id: sid, uuid: u, subtype: 'success', is_error: false });
if (mode === 'sleep-ignore') process.on('SIGINT', () => {});
let input = '';
process.stdin.on('data', d => { input += d; }).on('end', () => {
  if (mode === 'nosession' && i >= 0) process.exit(1);
  init();
  if (mode.startsWith('sleep')) {
    if (mode.endsWith('grand')) {
      const g = cp.spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
      fs.writeFileSync(path.join(LOG, 'grand-' + n + '.txt'), String(g.pid));
    }
    text('u1', 'a');
    setInterval(() => {}, 1000);
    return;
  }
  text('u1', 'a');
  if (mode === 'dupinit') { init(); text('u2', 'b'); }
  if (mode === 'dupuuid') text('u1', 'b');
  if (mode === 'wrongsid') text('u2', 'b');
  result('u9');
  if (mode === 'afterresult') text('u3', 'late');
  if (!mode.startsWith('sleep')) setTimeout(() => process.exit(0), 20);
});
`;

const codexScript = (log: string) => `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const LOG = ${JSON.stringify(log)};
fs.appendFileSync(path.join(LOG, 'codex-pids.txt'), process.pid + '\\n');
const mode = () => { try { return fs.readFileSync(path.join(LOG, 'mode.txt'), 'utf8').trim(); } catch { return 'normal'; } };
const out = v => process.stdout.write(JSON.stringify(v) + '\\n');
const delta = (turn, t) => out({ method: 'item/agentMessage/delta', params: { threadId: 'thr-1', turnId: turn, delta: t } });
const done = (turn, status) => out({ method: 'turn/completed', params: { threadId: 'thr-1', turn: { id: turn, status } } });
const thread = (id, p) => out({ id: p.id, result: { thread: { id }, model: p.params.model, sandbox: { type: 'readOnly' }, approvalPolicy: 'untrusted' } });
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  fs.appendFileSync(path.join(LOG, 'methods.jsonl'), JSON.stringify({ method: m.method, params: m.params }) + '\\n');
  const md = mode();
  if (m.method === 'initialize') out({ id: m.id, result: { userAgent: 'f', codexHome: 'h', platformFamily: 'unix', platformOs: 'linux' } });
  else if (m.method === 'mcpServerStatus/list') out({ id: m.id, result: { data: [], nextCursor: null } });
  else if (m.method === 'thread/start') thread('thr-1', m);
  else if (m.method === 'thread/resume') {
    if (md === 'resume-error') out({ id: m.id, error: { code: -32000, message: 'x' } });
    else thread(md === 'resume-other' ? 'other-thread' : m.params.threadId, m);
  } else if (m.method === 'turn/start') {
    if (md === 'deltabefore') delta('t1', 'early');
    out({ id: m.id, result: { turn: { id: 't1' } } });
    if (md.startsWith('hang')) delta('t1', 'a');
    else if (md === 'otherturn') { delta('t1', 'a'); done('t9', 'completed'); delta('t1', 'late'); }
    else if (md === 'dupcompleted') { delta('t1', 'a'); done('t1', 'completed'); done('t1', 'completed'); delta('t1', 'late'); }
    else if (md !== 'deltabefore') { delta('t1', 'ok'); done('t1', 'completed'); }
  } else if (m.method === 'turn/interrupt') {
    out({ id: m.id, result: {} });
    if (md === 'hang') done(m.params.turnId, 'interrupted');
    else if (md === 'hang-other') done('t9', 'interrupted');
  }
});
`;

async function fakeClis(t: { after(fn: () => Promise<void> | void): void }) {
  const dir = await temp('bin');
  const log = await temp('log');
  for (const [name, source] of [['claude', claudeScript(log)], ['codex', codexScript(log)]]) {
    await writeFile(join(dir, name), source);
    await chmod(join(dir, name), 0o755);
  }
  const previous = process.env.PATH;
  process.env.PATH = dir + delimiter + previous;
  t.after(async () => { process.env.PATH = previous; await rm(dir, { recursive: true, force: true }); await rm(log, { recursive: true, force: true }); });
  return {
    log,
    mode: (value: string) => writeFile(join(log, 'mode.txt'), value),
    claudeArgs: async () => (await readdir(log)).filter(f => /^claude-\d+\.json$/.test(f)).sort()
      .reduce(async (all, f) => [...await all, JSON.parse(await readFile(join(log, f), 'utf8')) as string[]], Promise.resolve([] as string[][])),
    codexCalls: async () => (await readFile(join(log, 'methods.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as { method: string; params: Record<string, unknown> })
  };
}

// ---- A stand-in for the web server ---------------------------------------------------------------

type Options = { resume?: boolean; state?: () => string; confirmRefused?: boolean };
function makeJob(adapter: string, chat: string, connection: string, resume = true) {
  return { version: 3, operation: 'agent.text.generate', connection, device: randomUUID(), id: randomUUID(), model: 'small',
    prompt: 'texto fictício', expiresAt: Date.now() + 90_000, adapter, folder: '', ...(resume ? { resume: '1', chat } : {}) };
}
function stub(job: ReturnType<typeof makeJob>, options: Options = {}) {
  const calls: { path: string; data: Record<string, string> }[] = [];
  const events: { action: string; text?: string }[] = [];
  const request = async (path: string, data: Record<string, string>) => {
    calls.push({ path, data });
    switch (path) {
      case 'next': return Response.json(job);
      case 'state': return Response.json({ state: options.state?.() ?? 'running' });
      case 'grant': return Response.json({ token: 'x'.repeat(43), expiresAt: job.expiresAt });
      case 'dispatch': return ok();
      case 'event':
        if (options.confirmRefused && data.action === 'cancelled_confirmed') return new Response(null, { status: 409 });
        events.push({ action: data.action, text: data.text });
        return ok();
      default: throw new Error('unexpected ' + path);
    }
  };
  return { calls, events, request };
}
const run = (adapter: unknown, job: ReturnType<typeof makeJob>, server: ReturnType<typeof stub>, sessions: unknown) =>
  executeRemoteAgent({ request: server.request, adapter, connection: job.connection, model: job.model, sessions, approve: async () => true });

const standardClaude = ['-p', '--verbose', '--output-format', 'stream-json', '--include-partial-messages',
  '--model', 'small', '--tools', '', '--permission-mode', 'dontAsk', '--disable-slash-commands',
  '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--no-session-persistence'];

// ---- Resume --------------------------------------------------------------------------------------

test('Claude: o mesmo chat retoma com --resume, outro chat não, e o id fica só no arquivo local 0600', async t => {
  const fx = await fakeClis(t);
  const dir = await temp('bridge');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessions = nativeSessions(dir);
  const adapter = createClaudeAdapter(undefined, { native: true });
  const connection = randomUUID(), chatA = randomUUID(), chatB = randomUUID();
  const bodies: unknown[] = [];
  for (const chat of [chatA, chatA, chatB]) {
    const job = makeJob('claude-code', chat, connection);
    const server = stub(job);
    assert.equal(await run(adapter, job, server, sessions), 'completed');
    bodies.push(server.calls);
  }
  const [first, second, third] = await fx.claudeArgs();
  assert(!first.includes('--no-session-persistence') && !first.includes('--resume'));
  const saved = await sessions.get(connection, chatA, 'claude-code');
  assert.match(saved, /^[\da-f-]{36}$/);
  assert.equal(second[second.indexOf('--resume') + 1], saved);
  assert(!second.includes('--no-session-persistence'));
  assert(!third.includes('--resume'), 'outro chat inicia sessão nova');
  assert.notEqual(await sessions.get(connection, chatB, 'claude-code'), saved);
  assert.equal(await sessions.get(connection, chatA, 'codex'), undefined, 'outro adaptador nunca usa o id');
  assert(!JSON.stringify(bodies).includes(saved), 'o id nativo nunca vai ao servidor');
  const file = join(dir, 'native-sessions.json');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  assert((await readFile(file, 'utf8')).includes(saved));
  assert.deepEqual((await readdir(dir)).sort(), ['native-sessions.json']);
});

test('Claude: sem a capacidade os argumentos são idênticos aos de hoje e nada é guardado', async t => {
  const fx = await fakeClis(t);
  const dir = await temp('bridge');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessions = nativeSessions(dir);
  const job = makeJob('claude-code', randomUUID(), randomUUID());
  assert.equal(await run(createClaudeAdapter(), job, stub(job), sessions), 'completed');
  assert.deepEqual(await fx.claudeArgs(), [standardClaude]);
  assert.deepEqual(await readdir(dir), []);
  // Capability present, but the server did not ask for resume: still the ephemeral arguments.
  const plain = makeJob('claude-code', randomUUID(), randomUUID(), false);
  assert.equal(await run(createClaudeAdapter(undefined, { native: true }), plain, stub(plain), sessions), 'completed');
  assert.deepEqual((await fx.claudeArgs())[1], standardClaude);
  assert.deepEqual(await readdir(dir), []);
});

test('Claude: --resume que falha esquece o id e o session_id diferente do pedido encerra', async t => {
  const fx = await fakeClis(t);
  const dir = await temp('bridge');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessions = nativeSessions(dir);
  const adapter = createClaudeAdapter(undefined, { native: true });
  const connection = randomUUID(), chat = randomUUID();
  await sessions.set(connection, chat, 'claude-code', randomUUID());
  await fx.mode('nosession');
  const job = makeJob('claude-code', chat, connection);
  assert.equal(await run(adapter, job, stub(job), sessions), 'failed');
  assert.equal(await sessions.get(connection, chat, 'claude-code'), undefined);
  // The init id differs from the requested one: nothing is accepted.
  await sessions.set(connection, chat, 'claude-code', randomUUID());
  await fx.mode('wrongsid');
  const again = makeJob('claude-code', chat, connection);
  const server = stub(again);
  assert.equal(await run(adapter, again, server, sessions), 'failed');
  assert.deepEqual(server.events.map(event => event.action), ['failed']);
  assert.equal(await sessions.get(connection, chat, 'claude-code'), undefined);
});

test('Codex: thread/start persistente, thread/resume no mesmo chat, nova thread em outro e args antigos sem a capacidade', async t => {
  const fx = await fakeClis(t);
  const dir = await temp('bridge');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessions = nativeSessions(dir);
  const adapter = createCodexAdapter(undefined, { native: true });
  const connection = randomUUID(), chatA = randomUUID(), chatB = randomUUID();
  const bodies: unknown[] = [];
  for (const chat of [chatA, chatA, chatB]) {
    const job = makeJob('codex', chat, connection);
    const server = stub(job);
    assert.equal(await run(adapter, job, server, sessions), 'completed');
    bodies.push(server.calls);
  }
  const threads = (await fx.codexCalls()).filter(call => ['thread/start', 'thread/resume'].includes(call.method));
  assert.deepEqual(threads.map(call => call.method), ['thread/start', 'thread/resume', 'thread/start']);
  assert.equal(threads[0].params.ephemeral, false);
  assert.deepEqual(threads[1].params, { threadId: 'thr-1', model: 'small', sandbox: 'read-only', approvalPolicy: 'untrusted' });
  assert.equal(await sessions.get(connection, chatA, 'codex'), 'thr-1');
  assert(!JSON.stringify(bodies).includes('thr-1'), 'o id nativo nunca vai ao servidor');
  assert.equal((await stat(join(dir, 'native-sessions.json'))).mode & 0o777, 0o600);

  const other = await temp('bridge');
  t.after(() => rm(other, { recursive: true, force: true }));
  const job = makeJob('codex', chatA, connection);
  assert.equal(await run(createCodexAdapter(), job, stub(job), nativeSessions(other)), 'completed');
  const last = (await fx.codexCalls()).filter(call => call.method === 'thread/start').at(-1)!;
  assert.deepEqual(last.params, { model: 'small', ephemeral: true, sandbox: 'read-only', approvalPolicy: 'untrusted' });
  assert.deepEqual(await readdir(other), []);
});

for (const mode of ['resume-other', 'resume-error']) {
  test(`Codex: ${mode} esquece a entrada e falha sem criar thread nova no mesmo turno`, async t => {
    const fx = await fakeClis(t);
    const dir = await temp('bridge');
    t.after(() => rm(dir, { recursive: true, force: true }));
    const sessions = nativeSessions(dir);
    const connection = randomUUID(), chat = randomUUID();
    await sessions.set(connection, chat, 'codex', 'thr-1');
    await fx.mode(mode);
    const job = makeJob('codex', chat, connection);
    const server = stub(job);
    assert.equal(await run(createCodexAdapter(undefined, { native: true }), job, server, sessions), 'failed');
    assert.equal(await sessions.get(connection, chat, 'codex'), undefined);
    const methods = (await fx.codexCalls()).map(call => call.method);
    assert(methods.includes('thread/resume') && !methods.includes('thread/start') && !methods.includes('turn/start'));
    assert.deepEqual(server.events.map(event => event.action), ['failed']);
  });
}

test('o armazenamento local valida ids, limita a 256 entradas e esquece tudo', async t => {
  const dir = await temp('bridge');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessions = nativeSessions(dir);
  const connection = randomUUID();
  await assert.rejects(sessions.set('x', randomUUID(), 'codex', 'a'));
  await assert.rejects(sessions.set(connection, randomUUID(), 'claude-code', 'não-uuid'));
  await assert.rejects(sessions.set(connection, randomUUID(), 'codex', '../x'));
  await assert.rejects(sessions.set(connection, randomUUID(), 'ollama', 'a'));
  const first = randomUUID();
  await sessions.set(connection, first, 'codex', 'primeiro');
  for (let i = 0; i < 256; i++) await sessions.set(connection, randomUUID(), 'codex', 'id-' + i);
  assert.equal(await sessions.get(connection, first, 'codex'), undefined, 'a entrada mais antiga sai primeiro');
  const stored = JSON.parse(await readFile(join(dir, 'native-sessions.json'), 'utf8')).entries;
  assert.equal(Object.keys(stored).length, 256);
  await writeFile(join(dir, 'native-sessions.json'), '{ quebrado', { mode: 0o600 });
  assert.equal(await sessions.get(connection, first, 'codex'), undefined);
  await sessions.set(connection, first, 'codex', 'novo');
  await sessions.forgetAll();
  assert.equal(await sessions.get(connection, first, 'codex'), undefined);
  assert.deepEqual(await readdir(dir), []);
});

// ---- Confirmed stop with real child processes ----------------------------------------------------

async function cancelRun(adapter: unknown, job: ReturnType<typeof makeJob>) {
  let text = 0;
  let cancelling = false;
  const server = stub(job, { state: () => (cancelling ? 'cancelling' : 'running') });
  const request = async (path: string, data: Record<string, string>) => {
    const response = await server.request(path, data);
    if (path === 'event' && data.action === 'text' && ++text) cancelling = true;
    return response;
  };
  const result = await executeRemoteAgent({ request, adapter, connection: job.connection, model: job.model, approve: async () => true });
  return { result, actions: server.events.map(event => event.action) };
}

test('Codex: turn/interrupt confirmado pelo mesmo turno gera cancelled_confirmed e o processo morre', async t => {
  const fx = await fakeClis(t);
  await fx.mode('hang');
  const { result, actions } = await cancelRun(createCodexAdapter(undefined, { native: true, stopTimeout: 1500 }), makeJob('codex', randomUUID(), randomUUID(), false));
  assert.equal(result, 'cancelled');
  assert.deepEqual(actions, ['text', 'cancelled_confirmed']);
  const interrupt = (await fx.codexCalls()).find(call => call.method === 'turn/interrupt');
  assert.deepEqual(interrupt?.params, { threadId: 'thr-1', turnId: 't1' });
  for (const pid of (await readFile(join(fx.log, 'codex-pids.txt'), 'utf8')).split('\n').filter(Boolean)) assert(await dies(Number(pid)));
});

for (const mode of ['hang-ignore', 'hang-other']) {
  test(`Codex: ${mode} não confirma, vira cancelamento do transporte e o processo recebe SIGKILL`, async t => {
    const fx = await fakeClis(t);
    await fx.mode(mode);
    const { result, actions } = await cancelRun(createCodexAdapter(undefined, { native: true, stopTimeout: 300 }), makeJob('codex', randomUUID(), randomUUID(), false));
    assert.equal(result, 'cancelled');
    assert.deepEqual(actions, ['text', 'cancelled']);
    for (const pid of (await readFile(join(fx.log, 'codex-pids.txt'), 'utf8')).split('\n').filter(Boolean)) assert(await dies(Number(pid)));
  });
}

test('Claude: SIGINT e saída do processo confirmam a parada, inclusive de processos filhos do grupo', async t => {
  const fx = await fakeClis(t);
  await fx.mode('sleep-grand');
  const { result, actions } = await cancelRun(createClaudeAdapter(undefined, { native: true, stopTimeout: 2000 }), makeJob('claude-code', randomUUID(), randomUUID(), false));
  assert.equal(result, 'cancelled');
  assert.deepEqual(actions, ['text', 'cancelled_confirmed']);
  assert(await dies(Number(await readFile(join(fx.log, 'pid-0.txt'), 'utf8'))));
  if (process.platform !== 'win32') assert(await dies(Number(await readFile(join(fx.log, 'grand-0.txt'), 'utf8'))), 'o grupo inteiro termina');
});

test('Claude: CLI que ignora SIGINT não confirma e recebe SIGKILL (grupo incluído)', async t => {
  const fx = await fakeClis(t);
  await fx.mode('sleep-ignore');
  const { result, actions } = await cancelRun(createClaudeAdapter(undefined, { native: true, stopTimeout: 300 }), makeJob('claude-code', randomUUID(), randomUUID(), false));
  assert.equal(result, 'cancelled');
  assert.deepEqual(actions, ['text', 'cancelled']);
  assert(await dies(Number(await readFile(join(fx.log, 'pid-0.txt'), 'utf8'))));
});

test('se o servidor recusar cancelled_confirmed, o Bridge registra o cancelamento do transporte', async t => {
  const fx = await fakeClis(t);
  await fx.mode('sleep');
  const job = makeJob('claude-code', randomUUID(), randomUUID(), false);
  let cancelling = false;
  const server = stub(job, { state: () => (cancelling ? 'cancelling' : 'running'), confirmRefused: true });
  const request = async (path: string, data: Record<string, string>) => {
    const response = await server.request(path, data);
    if (path === 'event' && data.action === 'text') cancelling = true;
    return response;
  };
  const result = await executeRemoteAgent({ request, adapter: createClaudeAdapter(undefined, { native: true, stopTimeout: 2000 }),
    connection: job.connection, model: job.model, approve: async () => true });
  assert.equal(result, 'cancelled');
  assert.deepEqual(server.events.map(event => event.action), ['text', 'cancelled_unconfirmed']);
});

test('sem a capacidade cancel.confirm o cancelamento continua só no transporte', async t => {
  const fx = await fakeClis(t);
  await fx.mode('sleep');
  const { result, actions } = await cancelRun(createClaudeAdapter(), makeJob('claude-code', randomUUID(), randomUUID(), false));
  assert.equal(result, 'cancelled');
  assert.deepEqual(actions, ['text', 'cancelled']);
});

// ---- Out-of-order frames -------------------------------------------------------------------------

type Frame = Record<string, unknown>;
function fakeTransport(frames: Frame[], sent: unknown[] = []) {
  return (_id: string, _args: string[], _signal: AbortSignal, protocol: (...a: unknown[]) => AsyncIterable<string>) =>
    protocol((message: unknown) => sent.push(message), (async function* () { yield* frames; })());
}
const spies = (resume?: string) => {
  const log: string[] = [];
  return { log, native: { ...(resume ? { resume } : {}), save: async (id: string) => { log.push('save:' + id); }, forget: async () => { log.push('forget'); } } };
};
async function collect(iterable: AsyncIterable<string>) {
  const texts: string[] = [];
  try { for await (const part of iterable) texts.push(part); return { texts, error: undefined }; }
  catch (error) { return { texts, error: error as Error }; }
}
const base = { model: 'small', prompt: 'p', beforeSend: async () => {} };

const sid = randomUUID();
const cInit = { type: 'system', subtype: 'init', session_id: sid, tools: [] };
const cText = (uuid: string, text: string, session = sid) => ({ type: 'stream_event', session_id: session, uuid, parent_tool_use_id: null,
  event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
const cResult = (uuid: string) => ({ type: 'result', session_id: sid, uuid, subtype: 'success', is_error: false });

test('Claude: init repetido, uuid repetido, frames depois do result e session_id diferente não passam', async () => {
  const make = (frames: Frame[], resume?: string) => {
    const spy = spies(resume);
    const adapter = createClaudeAdapter(fakeTransport(frames) as never, { native: true });
    return { spy, result: collect(adapter.start({ ...base, signal: new AbortController().signal, native: spy.native })) };
  };
  const dupInit = make([cInit, cText('a', 'um'), cInit, cText('b', 'dois'), cResult('z')]);
  const r1 = await dupInit.result;
  assert.deepEqual(r1.texts, ['um']); assert(r1.error);
  const dupUuid = await make([cInit, cText('a', 'um'), cText('a', 'dois'), cResult('z')]).result;
  assert.deepEqual(dupUuid.texts, ['um']); assert(dupUuid.error);
  const afterEnd = await make([cInit, cText('a', 'um'), cResult('z'), cText('c', 'tarde'), cResult('y')]).result;
  assert.deepEqual(afterEnd.texts, ['um']); assert.equal(afterEnd.error, undefined);
  const other = await make([cInit, cText('a', 'um', randomUUID()), cResult('z')]).result;
  assert.deepEqual(other.texts, []); assert(other.error);
  const resumed = make([{ ...cInit, session_id: randomUUID() }, cText('a', 'um'), cResult('z')], sid);
  const r5 = await resumed.result;
  assert.deepEqual(r5.texts, []); assert(r5.error);
  assert.deepEqual(resumed.spy.log, ['forget'], 'nada é salvo e o id pedido é esquecido');
  const notUuid = make([{ ...cInit, session_id: 's' }, cResult('z')]);
  assert((await notUuid.result).error);
  assert.deepEqual(notUuid.spy.log, []);
});

const cdx = {
  handshake: [{ id: 1, result: { userAgent: 'f', codexHome: 'h', platformFamily: 'unix', platformOs: 'linux' } }, { id: 4, result: { data: [], nextCursor: null } }],
  thread: (id = 'thr-1') => ({ id: 2, result: { thread: { id }, model: 'small', sandbox: { type: 'readOnly' }, approvalPolicy: 'untrusted' } }),
  turn: { id: 3, result: { turn: { id: 't1' } } },
  delta: (text: string, turn = 't1') => ({ method: 'item/agentMessage/delta', params: { threadId: 'thr-1', turnId: turn, delta: text } }),
  done: (turn = 't1', status = 'completed') => ({ method: 'turn/completed', params: { threadId: 'thr-1', turn: { id: turn, status } } })
};

test('Codex: turno errado, conclusão repetida, delta antes do início ou depois do fim e thread diferente não passam', async () => {
  const make = (frames: Frame[], resume?: string) => {
    const spy = spies(resume);
    const adapter = createCodexAdapter(fakeTransport([...cdx.handshake, ...frames]) as never, { native: true });
    return { spy, result: collect(adapter.start({ ...base, signal: new AbortController().signal, native: spy.native })) };
  };
  const otherTurn = await make([cdx.thread(), cdx.turn, cdx.delta('um'), cdx.done('t9'), cdx.delta('tarde')]).result;
  assert.deepEqual(otherTurn.texts, ['um']); assert(otherTurn.error);
  const repeated = await make([cdx.thread(), cdx.turn, cdx.delta('um'), cdx.done(), cdx.done(), cdx.delta('tarde')]).result;
  assert.deepEqual(repeated.texts, ['um']); assert.equal(repeated.error, undefined);
  const early = await make([cdx.thread(), cdx.delta('cedo'), cdx.turn, cdx.done()]).result;
  assert.deepEqual(early.texts, []); assert(early.error);
  const afterEnd = await make([cdx.thread(), cdx.turn, cdx.done(), cdx.delta('tarde')]).result;
  assert.deepEqual(afterEnd.texts, []); assert.equal(afterEnd.error, undefined);
  const interruptedAlone = await make([cdx.thread(), cdx.turn, cdx.delta('um'), cdx.done('t1', 'interrupted'), cdx.delta('tarde')]).result;
  assert.deepEqual(interruptedAlone.texts, ['um']); assert(interruptedAlone.error, 'interrupted sem pedido não é aceito');
  const mismatch = make([cdx.thread('outra'), cdx.turn, cdx.delta('um'), cdx.done()], 'thr-1');
  const r = await mismatch.result;
  assert.deepEqual(r.texts, []); assert(r.error);
  assert.deepEqual(mismatch.spy.log, ['forget']);
  const fresh = make([cdx.thread(), cdx.turn, cdx.delta('um'), cdx.done()]);
  assert.deepEqual((await fresh.result).texts, ['um']);
  assert.deepEqual(fresh.spy.log, ['save:thr-1']);
});

// ---- Server --------------------------------------------------------------------------------------

test('servidor: capacidades nativas não verificadas são descartadas sem derrubar o texto', async t => {
  const db = await openDatabase();
  t.after(() => db.close());
  const { rows: [{ id: owner }] } = await db.query<{ id: string }>(
    "INSERT INTO account(name,email,password) VALUES ('Demo',$1,'fixture') RETURNING id", [randomUUID() + '@example.test']);
  const workspace = await db.transaction(tx => insertWorkspace(tx, owner, 'Demo'));
  const device = async () => (await db.query<{ id: string }>(
    "INSERT INTO device(name,token_hash,workspace_id) VALUES ('PC',$1,$2) RETURNING id", [hashToken(randomBytes(32).toString('base64url')), workspace])).rows[0].id;
  const fields = (extra: Record<string, string> = {}) => new URLSearchParams({ adapter: 'codex', version: '1.0', model: 'small', instance: 'i' + randomBytes(4).toString('hex'),
    contractVersion: '3', auth: 'ok', capabilities: 'detect,auth.status,chat.text,cancel,approval.relay,session.resume,cancel.confirm', ...extra });
  const stored = async (id: string | undefined) => id ? (await db.query<{ capabilities: string[] }>('SELECT capabilities FROM agent_connection WHERE id=$1', [id])).rows[0].capabilities : undefined;
  assert.deepEqual(await stored(await announce(db, await device(), fields())), ['detect', 'auth.status', 'chat.text', 'cancel']);
  assert.deepEqual(await stored(await announce(db, await device(), fields(), new Set(['codex@1.0']))), ['detect', 'auth.status', 'chat.text', 'cancel', 'approval.relay']);
  assert.deepEqual(await stored(await announce(db, await device(), fields(), new Set(), new Set(['codex@0.9']))), ['detect', 'auth.status', 'chat.text', 'cancel']);
  assert.deepEqual(await stored(await announce(db, await device(), fields(), new Set(), new Set(['codex@1.0']))),
    ['detect', 'auth.status', 'chat.text', 'cancel', 'session.resume', 'cancel.confirm']);
  assert.equal(await announce(db, await device(), fields({ capabilities: 'detect,chat.text,session.resume,x' })), undefined);
  assert.throws(() => parseVerifiedNative('ollama@1.0'));
  assert.throws(() => parseVerifiedNative('codex'));
  assert.deepEqual([...parseVerifiedNative(undefined)], []);
  assert.deepEqual([...parseVerifiedNative('codex@1.0, claude-code@2.1.0')], ['codex@1.0', 'claude-code@2.1.0']);
});

test('servidor real: resume só com a capacidade, provider_confirmed só com cancel.confirm e a UI mostra os rótulos', async t => {
  const db = await openDatabase();
  const verified = new Set(['codex@1.0']);
  const server = createTalkByteServer(db, undefined, undefined, undefined, undefined, undefined, undefined, verified);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); server.close(); await db.close(); });
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const web = (method: string, path: string, cookie: string, fields?: Record<string, string>) => fetch(origin + path, {
    method, body: fields && new URLSearchParams(fields), redirect: 'manual', headers: { Origin: origin, Cookie: 'tb_session=' + cookie } });
  const bridge = (bearer: string) => (path: string, data: Record<string, string>) => fetch(origin + '/api/bridge/v1/agent/' + path, {
    method: 'POST', body: new URLSearchParams(data), headers: { Authorization: 'Bearer ' + bearer } });
  const { rows: [{ id: owner }] } = await db.query<{ id: string }>(
    "INSERT INTO account(name,email,password) VALUES ('Demo',$1,'fixture') RETURNING id", [randomUUID() + '@example.test']);
  const workspace = await db.transaction(tx => insertWorkspace(tx, owner, 'Demo'));
  const token = await createSession(db, owner);
  const hash = hashToken(token);
  const machine = async (version: string) => {
    const bearer = randomBytes(32).toString('base64url');
    const { rows: [{ id }] } = await db.query<{ id: string }>(
      "INSERT INTO device(name,token_hash,workspace_id) VALUES ('PC',$1,$2) RETURNING id", [hashToken(bearer), workspace]);
    const connection = await announce(db, id, new URLSearchParams({ adapter: 'codex', version, model: 'small', instance: 'i' + id.slice(0, 8),
      contractVersion: '3', auth: 'ok', capabilities: 'detect,auth.status,chat.text,session.resume,cancel.confirm' }), new Set(), version === '1.0' ? verified : new Set());
    assert(connection && await manageConnection(db, owner, workspace, connection, 'connect', hash));
    return { id, bearer, connection };
  };
  const withCap = await machine('1.0');
  const without = await machine('2.0');
  const start = (pc: { id: string; connection: string }) =>
    web('POST', `/agent/start?workspace=${workspace}`, token, { selection: `${pc.id}|small|${pc.connection}`, prompt: 'texto fictício' });

  const attempt = async (pc: typeof withCap) => {
    assert.equal((await start(pc)).status, 303);
    const b = bridge(pc.bearer);
    const next = await (await b('next', { model: 'small', connection: pc.connection })).json() as { id: string; resume?: string; chat?: string };
    const scope = { id: next.id, connection: pc.connection, operation: 'agent.text.generate', model: 'small' };
    const grant = await (await b('grant', scope)).json() as { token: string };
    assert.equal((await b('dispatch', { ...scope, token: grant.token })).status, 204);
    return { b, next };
  };
  const cancel = async (pc: typeof withCap, id: string) => {
    const { rows: [{ chat_id }] } = await db.query<{ chat_id: string }>('SELECT chat_id FROM agent_job WHERE id=$1', [id]);
    assert.equal((await web('POST', `/agent/cancel?workspace=${workspace}`, token, { id, chat: chat_id })).status, 303);
  };

  const a = await attempt(withCap);
  assert.equal(a.next.resume, '1');
  assert.match(a.next.chat ?? '', /^[\da-f-]{36}$/);
  const bAttempt = await attempt(without);
  assert.equal(bAttempt.next.resume, undefined);
  assert.equal(bAttempt.next.chat, undefined);

  // Without cancel.confirm the proof is refused and the normal acknowledgement still works.
  await cancel(without, bAttempt.next.id);
  const refused = await bAttempt.b('event', { id: bAttempt.next.id, connection: without.connection, action: 'cancelled_confirmed', sequence: '1' });
  assert.equal(refused.status, 409);
  assert.equal((await bAttempt.b('event', { id: bAttempt.next.id, connection: without.connection, action: 'cancelled', sequence: '1' })).status, 204);
  assert.equal((await db.query<{ end_reason: string }>('SELECT end_reason FROM agent_job WHERE id=$1', [bAttempt.next.id])).rows[0].end_reason, 'transport_aborted');

  await cancel(withCap, a.next.id);
  const accepted = await a.b('event', { id: a.next.id, connection: withCap.connection, action: 'cancelled_confirmed', sequence: '1' });
  assert.equal(accepted.status, 204);
  const { rows: [job] } = await db.query<{ state: string; end_reason: string }>('SELECT state,end_reason FROM agent_job WHERE id=$1', [a.next.id]);
  assert.deepEqual(job, { state: 'cancelled', end_reason: 'provider_confirmed' });
  assert.equal((await a.b('event', { id: a.next.id, connection: withCap.connection, action: 'cancelled_confirmed', sequence: '2' })).status, 409);

  // UI: labels appear only for the connection that has the capability.
  const room = (pc: typeof withCap) => encodeURIComponent(`${pc.id}|small|${pc.connection}`);
  const page = async (pc: typeof withCap) => (await web('GET', `/agent?workspace=${workspace}&room=${room(pc)}`, token)).text();
  const withPage = await page(withCap);
  assert.match(withPage, /Retomar conversa · Parada confirmada/);
  assert.match(withPage, /Cancelada\. A ferramenta confirmou que parou\./);
  const withoutPage = await page(without);
  assert(!withoutPage.includes('Retomar conversa') && !withoutPage.includes('Parada confirmada') && !withoutPage.includes('confirmou que parou'));
  const integrations = await (await web('GET', `/integrations?workspace=${workspace}`, token)).text();
  assert.equal(integrations.split('Retomar conversa').length - 1, 1);
  const script = await (await fetch(origin + '/agent.js')).text();
  assert.match(script, /\['provider_confirmed', 'A ferramenta confirmou que parou\.'\]/);
});
