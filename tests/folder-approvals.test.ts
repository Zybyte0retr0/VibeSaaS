import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { chmod, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { insertWorkspace } from '../apps/web/src/workspaces.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { announce, manageConnection } from '../apps/web/src/agent-connections.ts';

// Synthetic folders, labels and fake CLIs only. Nothing here touches a real provider.
const load = (file: string) => import(new URL('../apps/bridge/' + file, import.meta.url).href);
const { executeRemoteAgent } = await load('adapters/remote-agent.mjs');
const { createClaudeAdapter } = await load('adapters/claude-code.mjs');
const { createCodexAdapter } = await load('adapters/codex.mjs');
const { exchange } = await load('adapters/cli.mjs');
const { folderStore } = await load('folders.mjs');
const mcpScript = new URL('../apps/bridge/adapters/permission-mcp.mjs', import.meta.url).pathname;

type Store = { add(path: string): Promise<{ id: string; label: string; path: string }>; remove(id: string): Promise<boolean> };
type Relay = (q: { ref: string; kind: string; tool?: string; paths: string[] }) => Promise<boolean>;
const temp = (name: string) => mkdtemp(join(tmpdir(), 'tb-' + name + '-'));
const ok = () => new Response(null, { status: 204 });

async function workspaceFixture() {
  const bridgeDir = await temp('bridge');
  const folder = await temp('folder');
  const outside = await temp('outside');
  const store: Store = folderStore(bridgeDir);
  const entry = await store.add(folder);
  return { bridgeDir, folder: entry.path, outside, store, entry,
    async dispose() { await Promise.all([bridgeDir, folder, outside].map(path => rm(path, { recursive: true, force: true }))); } };
}

function makeJob(adapter: string, folder: string) {
  return { version: 3, operation: 'agent.text.generate', connection: randomUUID(), device: randomUUID(), id: randomUUID(),
    model: 'small', prompt: 'texto fictício', expiresAt: Date.now() + 90_000, adapter, folder };
}

// A stand-in for the web server: records calls and answers the decisions it is given.
function stub(job: ReturnType<typeof makeJob>, options: { state?: () => string; decision?: () => Response } = {}) {
  const calls: { path: string; data: Record<string, string> }[] = [];
  const events: { action: string; text?: string }[] = [];
  const request = async (path: string, data: Record<string, string>) => {
    calls.push({ path, data });
    switch (path) {
      case 'next': return Response.json(job);
      case 'state': return Response.json({ state: options.state?.() ?? 'running' });
      case 'grant': return Response.json({ token: 'x'.repeat(43), expiresAt: job.expiresAt });
      case 'dispatch': return ok();
      case 'event': events.push({ action: data.action, text: data.text }); return ok();
      case 'approval': return Response.json({ approval: randomUUID() }, { status: 201 });
      case 'decision': return options.decision?.() ?? Response.json({ decision: 'allow' });
      default: throw new Error('unexpected ' + path);
    }
  };
  return { calls, events, request, count: (path: string) => calls.filter(call => call.path === path).length };
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function dies(pid: number, within = 2000) {
  const start = Date.now();
  while (Date.now() - start < within) { if (!alive(pid)) return Date.now() - start; await sleep(50); }
  return -1;
}
async function waitFor(path: string) {
  for (let i = 0; i < 200; i++) { try { return await readFile(path, 'utf8'); } catch { await sleep(25); } }
  throw new Error('arquivo não apareceu');
}

// ---- Fake CLIs -----------------------------------------------------------------------------------

const claudeScript = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const cwd = process.cwd(), args = process.argv.slice(2);
let mode = 'normal';
try { mode = fs.readFileSync(path.join(cwd, 'mode.txt'), 'utf8').trim(); } catch {}
fs.writeFileSync(path.join(cwd, 'pid.txt'), String(process.pid));
fs.writeFileSync(path.join(cwd, 'args.json'), JSON.stringify({ args, cwd }));
const out = value => process.stdout.write(JSON.stringify(value) + '\\n');
const tools = mode === 'bash' ? ['Read', 'Bash'] : ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'mcp__talkbyte__approve'];
out({ type: 'system', subtype: 'init', session_id: 's', tools });
(async () => {
  if (mode === 'sleep' || mode === 'bash') return setInterval(() => {}, 1000);
  const cfg = JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers.talkbyte;
  const mcp = cp.spawn(cfg.command, cfg.args, { env: { ...process.env, ...cfg.env }, stdio: ['pipe', 'pipe', 'ignore'] });
  const pending = new Map(); let buffer = '', n = 0;
  mcp.stdout.on('data', chunk => {
    buffer += chunk;
    for (let i; (i = buffer.indexOf('\\n')) >= 0;) { const m = JSON.parse(buffer.slice(0, i)); buffer = buffer.slice(i + 1); pending.get(m.id)?.(m); }
  });
  const call = (method, params) => new Promise(resolve => {
    const id = ++n; pending.set(id, resolve);
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n');
  });
  await call('initialize', { protocolVersion: '2025-06-18' });
  const ask = async (tool_name, input, tool_use_id) =>
    JSON.parse((await call('tools/call', { name: 'approve', arguments: { tool_name, input, tool_use_id } })).result.content[0].text).behavior;
  const edit = await ask('Edit', { file_path: path.join(cwd, 'a.txt') }, 't1');
  const read = await ask('Read', { file_path: '/etc/hostname' }, 't2');
  const bash = await ask('Bash', { command: 'ls' }, 't3');
  mcp.kill();
  const frame = (uuid, extra) => out({ session_id: 's', uuid, parent_tool_use_id: null, ...extra });
  frame('a1', { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'Edit', id: 't1' } } });
  frame('a2', { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: 'SECRET-TOOL-CONTENT' } } });
  frame('a3', { type: 'user', message: { content: [{ type: 'tool_result', content: 'SECRET-TOOL-CONTENT' }] } });
  frame('a4', { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'edit=' + edit + ';read=' + read + ';bash=' + bash } } });
  frame('a5', { type: 'result', subtype: 'success', is_error: false });
})();
`;

const codexScript = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const cwd = process.cwd();
let mode = 'normal';
try { mode = fs.readFileSync(path.join(cwd, 'mode.txt'), 'utf8').trim(); } catch {}
const out = value => process.stdout.write(JSON.stringify(value) + '\\n');
const waiters = new Map();
const ask = (id, method, params) => new Promise(resolve => { waiters.set(id, resolve); out({ id, method, params }); });
const item = (id, type, extra) => out({ method: 'item/started', params: { threadId: 'thread', turnId: 'turn', item: { id, type, ...extra } } });
async function run() {
  if (mode === 'unknown') { await ask(100, 'item/permissions/requestApproval', { threadId: 'thread', turnId: 'turn', itemId: 'p1' }); return; }
  item('i1', 'fileChange', { changes: [{ path: path.join(cwd, 'a.txt'), kind: 'update', diff: '' }] });
  const r1 = await ask(100, 'item/fileChange/requestApproval', { threadId: 'thread', turnId: 'turn', itemId: 'i1' });
  item('i2', 'fileChange', { changes: [{ path: '/etc/outside.txt', kind: 'update', diff: '' }] });
  const r2 = await ask(101, 'item/fileChange/requestApproval', { threadId: 'thread', turnId: 'turn', itemId: 'i2' });
  const r3 = await ask(102, 'item/commandExecution/requestApproval', { threadId: 'thread', turnId: 'turn', itemId: 'c1', command: 'ls' });
  const r4 = await ask(103, 'item/fileChange/requestApproval', { threadId: 'thread', turnId: 'turn', itemId: 'ghost' });
  const text = ['i1=' + r1.result.decision, 'i2=' + r2.result.decision, 'cmd=' + r3.result.decision, 'ghost=' + r4.result.decision].join(';');
  out({ method: 'item/agentMessage/delta', params: { threadId: 'thread', turnId: 'turn', delta: text } });
  out({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
}
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') out({ id: m.id, result: { userAgent: 'f', codexHome: 'h', platformFamily: 'unix', platformOs: 'linux' } });
  else if (m.method === 'mcpServerStatus/list') out({ id: m.id, result: { data: [], nextCursor: null } });
  else if (m.method === 'thread/start') {
    fs.writeFileSync(path.join(cwd, 'thread.json'), JSON.stringify(m.params));
    out({ id: m.id, result: { thread: { id: 'thread' }, model: m.params.model, sandbox: { type: 'workspaceWrite' }, approvalPolicy: 'untrusted' } });
  } else if (m.method === 'turn/start') { out({ id: m.id, result: { turn: { id: 'turn' } } }); run(); }
  else if (m.id !== undefined && waiters.has(m.id)) waiters.get(m.id)(m);
});
`;

// Puts fake `claude` and `codex` first in PATH for the child processes the adapters start.
async function fakeClis(t: { after(fn: () => Promise<void> | void): void }) {
  const dir = await temp('bin');
  for (const [name, source] of [['claude', claudeScript], ['codex', codexScript]]) {
    await writeFile(join(dir, name), source);
    await chmod(join(dir, name), 0o755);
  }
  const previous = process.env.PATH;
  process.env.PATH = dir + delimiter + previous;
  t.after(async () => { process.env.PATH = previous; await rm(dir, { recursive: true, force: true }); });
}

// ---- Relay: local checks before the server hears about anything ----------------------------------

test('o relay recusa localmente caminhos fora da pasta e só consulta o servidor para os de dentro', async t => {
  const fx = await workspaceFixture();
  t.after(() => fx.dispose());
  await symlink(fx.outside, join(fx.folder, 'escape'));
  await writeFile(join(fx.outside, 'secreto.txt'), 'fictício');
  const job = makeJob('fixture', fx.entry.id);
  const server = stub(job);
  const results: Record<string, boolean> = {};
  const adapter = {
    id: 'fixture', capabilities: () => ['approval.relay'],
    async *start(req: { requestApproval: Relay; workspace: { root: string } }) {
      assert.equal(req.workspace.root, fx.folder);
      const ask = async (name: string, q: Parameters<Relay>[0]) => { results[name] = await req.requestApproval(q); };
      await ask('dotdot', { ref: 'r1', kind: 'read', paths: ['../x'] });
      await ask('absolute', { ref: 'r2', kind: 'read', paths: [join(fx.outside, 'secreto.txt')] });
      await ask('symlink', { ref: 'r3', kind: 'write', paths: [join(fx.folder, 'escape', 'secreto.txt')] });
      await ask('relsymlink', { ref: 'r4', kind: 'write', paths: ['escape/novo.txt'] });
      await ask('empty', { ref: 'r5', kind: 'read', paths: [] });
      await ask('mixed', { ref: 'r6', kind: 'read', paths: ['a.txt', '../x'] });
      await ask('badref', { ref: 'x y', kind: 'read', paths: ['a.txt'] });
      await ask('badkind', { ref: 'r7', kind: 'command', paths: ['a.txt'] });
      assert.equal(server.count('approval'), 0);
      await ask('inside', { ref: 'ok1', kind: 'write', paths: ['sub/novo.txt'] });
      assert.equal(server.count('approval'), 1);
      await ask('repeated', { ref: 'ok1', kind: 'write', paths: ['sub/novo.txt'] });
      assert.equal(server.count('approval'), 1);
      yield 'fim';
    }
  };
  const result = await executeRemoteAgent({ request: server.request, adapter, connection: job.connection, model: job.model,
    folders: fx.store as never, approve: async () => true });
  assert.equal(result, 'completed');
  assert.deepEqual(results, { dotdot: false, absolute: false, symlink: false, relsymlink: false, empty: false, mixed: false,
    badref: false, badkind: false, inside: true, repeated: false });
  const approval = server.calls.find(call => call.path === 'approval')!;
  assert.deepEqual(approval.data, { id: job.id, connection: job.connection, ref: 'ok1', kind: 'write', scope: fx.entry.id });
  assert(!JSON.stringify(server.calls).includes(fx.folder), 'o caminho local nunca vai ao servidor');
});

test('o relay trata deny, prazo e erro de decisão como recusa', async t => {
  const fx = await workspaceFixture();
  t.after(() => fx.dispose());
  for (const [name, decision] of [
    ['deny', () => Response.json({ decision: 'deny' })],
    ['prazo', () => new Response(null, { status: 409 })],
    ['erro', () => { throw new Error('rede'); }],
    ['estado', () => Response.json({ decision: 'allow' })]
  ] as const) {
    const job = makeJob('fixture', fx.entry.id);
    const server = stub(job, { decision, state: () => name === 'estado' && server.count('decision') ? 'revoked' : 'running' });
    let verdict: boolean | undefined;
    const adapter = { id: 'fixture', capabilities: () => ['approval.relay'],
      async *start(req: { requestApproval: Relay }) {
        verdict = await req.requestApproval({ ref: 'ref1', kind: 'read', paths: ['a.txt'] });
        yield 'x';
      } };
    await executeRemoteAgent({ request: server.request, adapter, connection: job.connection, model: job.model,
      folders: fx.store as never, approve: async () => true });
    assert.equal(verdict, false, name);
  }
});

test('pasta ausente no Bridge recusa a tentativa sem iniciar o CLI', async t => {
  const fx = await workspaceFixture();
  t.after(() => fx.dispose());
  await fx.store.remove(fx.entry.id);
  const job = makeJob('fixture', fx.entry.id);
  const server = stub(job);
  let started = 0, asked = 0;
  const adapter = { id: 'fixture', capabilities: () => ['approval.relay'], async *start() { started++; yield 'x'; } };
  const result = await executeRemoteAgent({ request: server.request, adapter, connection: job.connection, model: job.model,
    folders: fx.store as never, approve: async () => { asked++; return true; } });
  assert.equal(result, 'denied');
  assert.deepEqual([started, asked, server.count('grant')], [0, 0, 0]);
  assert.deepEqual(server.events.map(event => event.action), ['deny']);
  // Without the relay capability the folder is refused as well, and so is a store that was never given.
  const store = folderStore(fx.bridgeDir);
  const again = await store.add(fx.folder);
  const noRelay = stub({ ...job, folder: again.id });
  assert.equal(await executeRemoteAgent({ request: noRelay.request, adapter: { ...adapter, capabilities: () => ['detect'] },
    connection: job.connection, model: job.model, folders: store, approve: async () => true }), 'denied');
  assert.equal(started, 0);
});

// ---- Watchdog with a real child process ---------------------------------------------------------

for (const cause of ['removida localmente', 'revogada no servidor']) {
  test(`o vigia mata o processo filho quando a pasta é ${cause}`, async t => {
    await fakeClis(t);
    const fx = await workspaceFixture();
    t.after(() => fx.dispose());
    await writeFile(join(fx.folder, 'mode.txt'), 'sleep');
    const job = makeJob('claude-code', fx.entry.id);
    let revoked = false;
    const server = stub(job, { state: () => revoked ? 'revoked' : 'running' });
    const adapter = createClaudeAdapter(undefined, { folders: true });
    const finished = executeRemoteAgent({ request: server.request, adapter, connection: job.connection, model: job.model,
      folders: fx.store as never, approve: async () => true });
    const pid = Number(await waitFor(join(fx.folder, 'pid.txt')));
    assert(alive(pid));
    const recorded = JSON.parse(await readFile(join(fx.folder, 'args.json'), 'utf8'));
    assert.equal(recorded.cwd, fx.folder);
    assert.equal(recorded.args[recorded.args.indexOf('--permission-prompt-tool') + 1], 'mcp__talkbyte__approve');
    assert.equal(recorded.args[recorded.args.indexOf('--tools') + 1], 'Read,Edit,Write,Glob,Grep');
    if (cause === 'removida localmente') await fx.store.remove(fx.entry.id); else revoked = true;
    const elapsed = await dies(pid);
    assert(elapsed >= 0 && elapsed <= 2000, 'o filho deve morrer em até 2 s: ' + elapsed);
    const result = await finished;
    assert.equal(result, cause === 'removida localmente' ? 'failed' : 'revoked');
    // The private MCP directory is gone and the authorized folder itself is untouched.
    const mcp = recorded.args[recorded.args.indexOf('--mcp-config') + 1];
    await assert.rejects(stat(mcp));
    assert((await stat(fx.folder)).isDirectory());
  });
}

// ---- permission-mcp.mjs ---------------------------------------------------------------------------

async function mcpSession(env: Record<string, string>) {
  const child = spawn(process.execPath, [mcpScript], { env: { PATH: process.env.PATH ?? '', ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
  let buffer = '';
  const waiting = new Map<number, (message: Record<string, unknown>) => void>();
  child.stdout.on('data', chunk => {
    buffer += chunk;
    for (let i; (i = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
      waiting.get(message.id)?.(message);
    }
  });
  let n = 0;
  return {
    child,
    send: (line: string) => child.stdin.write(line + '\n'),
    call: (method: string, params?: unknown) => new Promise<Record<string, unknown>>(resolve => {
      const id = ++n;
      waiting.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    }),
    end: () => { child.kill(); }
  };
}
const verdict = (response: Record<string, unknown>) =>
  JSON.parse(((response.result as { content: { text: string }[] }).content[0]).text);

test('servidor MCP de aprovação: protocolo, allow, deny e falhas fecham', async t => {
  const seen: { auth?: string; body: unknown; url?: string }[] = [];
  let answer: (() => { status: number; body: string }) = () => ({ status: 200, body: '{"allow":true}' });
  const endpoint = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      let body: unknown; try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { body = 'malformado'; }
      seen.push({ auth: req.headers.authorization, body, url: req.url });
      const { status, body: text } = answer();
      res.writeHead(status).end(text);
    });
  });
  endpoint.listen(0, '127.0.0.1');
  await once(endpoint, 'listening');
  const address = endpoint.address();
  assert(address && typeof address !== 'string');
  const token = randomBytes(32).toString('base64url');
  const url = `http://127.0.0.1:${address.port}/approve`;
  const mcp = await mcpSession({ TALKBYTE_APPROVAL_URL: url, TALKBYTE_APPROVAL_TOKEN: token });
  t.after(() => { mcp.end(); endpoint.closeAllConnections(); endpoint.close(); });

  const init = await mcp.call('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'f', version: '1' } });
  const result = init.result as { protocolVersion: string; capabilities: { tools: unknown }; serverInfo: { name: string } };
  assert.equal(result.protocolVersion, '2025-03-26');
  assert.deepEqual(result.capabilities, { tools: {} });
  assert(result.serverInfo.name);
  mcp.send(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  const list = (await mcp.call('tools/list')).result as { tools: { name: string; inputSchema: { type: string; properties: Record<string, unknown> } }[] };
  assert.deepEqual(list.tools.map(tool => tool.name), ['approve']);
  assert.equal(list.tools[0].inputSchema.type, 'object');
  assert.deepEqual(Object.keys(list.tools[0].inputSchema.properties), ['tool_name', 'input', 'tool_use_id']);
  assert.equal(((await mcp.call('nada/existe')).error as { code: number }).code, -32601);
  mcp.send('isto não é json');

  const input = { file_path: 'a.txt', old_string: 'x' };
  const call = (args: unknown) => mcp.call('tools/call', { name: 'approve', arguments: args });
  const allowed = verdict(await call({ tool_name: 'Edit', input, tool_use_id: 'u1' }));
  assert.deepEqual(allowed, { behavior: 'allow', updatedInput: input });
  assert.equal(seen[0].auth, 'Bearer ' + token);
  assert.equal(seen[0].url, '/approve');
  assert.deepEqual(seen[0].body, { tool_name: 'Edit', input, tool_use_id: 'u1' });

  const refusal = { behavior: 'deny', message: 'Recusado pelo TalkByte.' };
  answer = () => ({ status: 200, body: '{"allow":false}' });
  assert.deepEqual(verdict(await call({ tool_name: 'Edit', input })), refusal);
  for (const bad of [{ status: 200, body: 'não é json' }, { status: 200, body: '{"allow":"true"}' }, { status: 200, body: '[]' },
    { status: 500, body: '{"allow":true}' }, { status: 200, body: '{"allow":true,"x":"' + 'a'.repeat(5000) + '"}' }]) {
    answer = () => bad;
    assert.deepEqual(verdict(await call({ tool_name: 'Edit', input })), refusal, bad.body.slice(0, 20));
  }
  const before = seen.length;
  answer = () => ({ status: 200, body: '{"allow":true}' });
  for (const bad of [undefined, null, 'texto', { input }, { tool_name: 7, input }, { tool_name: 'Edit' }, { tool_name: 'Edit', input: [] },
    { tool_name: 'Edit', input: { big: 'x'.repeat(70_000) } }]) {
    assert.deepEqual(verdict(await call(bad)), refusal, JSON.stringify(bad)?.slice(0, 30));
  }
  assert.equal(seen.length, before, 'formatos inválidos nem chegam ao Bridge');
  assert.equal(((await mcp.call('tools/call', { name: 'outra', arguments: {} })).error as { code: number }).code, -32602);

  // Endpoint offline, and an endpoint that is not loopback HTTP.
  endpoint.closeAllConnections();
  endpoint.close();
  await once(endpoint, 'close');
  assert.deepEqual(verdict(await call({ tool_name: 'Edit', input })), refusal);
  const remote = await mcpSession({ TALKBYTE_APPROVAL_URL: 'http://example.test/approve', TALKBYTE_APPROVAL_TOKEN: token });
  t.after(() => remote.end());
  assert.deepEqual(verdict(await remote.call('tools/call', { name: 'approve', arguments: { tool_name: 'Edit', input } })), refusal);
});

test('o endpoint de loopback só aceita POST /approve com o token e corpo pequeno', async () => {
  const { startApprovalServer, mapTool } = await load('adapters/claude-folder.mjs');
  const seen: unknown[] = [];
  const endpoint = await startApprovalServer(async (q: unknown) => { seen.push(q); return true; });
  try {
    const post = (body: string, headers: Record<string, string> = {}, path = '', method = 'POST') =>
      fetch(endpoint.url + path, { method, body: method === 'POST' ? body : undefined, headers: { ...headers }, redirect: 'error' });
    const auth = { Authorization: 'Bearer ' + endpoint.token };
    const body = JSON.stringify({ tool_name: 'Read', input: { file_path: 'a' }, tool_use_id: 'u' });
    assert.match(endpoint.url, /^http:\/\/127\.0\.0\.1:\d+\/approve$/);
    assert.equal((await post(body)).status, 401);
    assert.equal((await post(body, { Authorization: 'Bearer ' + 'x'.repeat(43) })).status, 401);
    assert.equal((await post(body, auth, '/outro')).status, 404);
    assert.equal((await post(body, auth, '', 'GET')).status, 404);
    assert.equal((await post('não json', auth)).status, 400);
    assert.equal((await post(JSON.stringify({ tool_name: 'Read', input: { x: 'a'.repeat(70_000) } }), auth).catch(() => ({ status: 413 }))).status, 413);
    assert.deepEqual(seen, []);
    assert.deepEqual(await (await post(body, auth)).json(), { allow: true });
    assert.equal(seen.length, 1);
  } finally { await endpoint.close(); }
  await assert.rejects(fetch(endpoint.url, { method: 'POST', body: '{}' }));
  const root = '/pasta';
  assert.deepEqual(mapTool('Read', { file_path: 'a.txt' }, root), { kind: 'read', tool: 'Leitura', paths: ['a.txt'] });
  assert.deepEqual(mapTool('Grep', { pattern: 'x' }, root)?.paths, [root]);
  assert.deepEqual(mapTool('Glob', { pattern: '**/*.ts', path: 'src' }, root)?.paths, ['src']);
  assert.equal(mapTool('Glob', { pattern: '../**/*' }, root), undefined);
  assert.equal(mapTool('Glob', { pattern: '/etc/*' }, root), undefined);
  assert.equal(mapTool('Grep', { pattern: 'x', glob: '../*' }, root), undefined);
  assert.equal(mapTool('Read', {}, root), undefined);
  assert.equal(mapTool('Write', { file_path: 'b.txt' }, root)?.kind, 'write');
  assert.equal(mapTool('NotebookEdit', { notebook_path: 'n.ipynb' }, root)?.kind, 'write');
  assert.equal(mapTool('Bash', { command: 'ls' }, root), undefined);
  assert.equal(mapTool('WebFetch', { url: 'x' }, root), undefined);
});

// ---- Adapters with fake CLIs through the real relay ---------------------------------------------

test('Claude em modo pasta: Edit dentro é aprovado, Read fora e outras ferramentas são recusados, e o conteúdo das ferramentas não vira texto', async t => {
  await fakeClis(t);
  const fx = await workspaceFixture();
  t.after(() => fx.dispose());
  const job = makeJob('claude-code', fx.entry.id);
  const server = stub(job);
  const result = await executeRemoteAgent({ request: server.request, adapter: createClaudeAdapter(undefined, { folders: true }),
    connection: job.connection, model: job.model, folders: fx.store as never, approve: async () => true });
  assert.equal(result, 'completed');
  assert.equal(server.count('approval'), 1, 'só o Edit dentro da pasta chega ao servidor');
  assert.equal(server.calls.find(call => call.path === 'approval')!.data.kind, 'write');
  assert.match(server.calls.find(call => call.path === 'approval')!.data.ref, /^c-[\da-f]{24}$/);
  const text = server.events.filter(event => event.action === 'text').map(event => event.text).join('');
  assert.equal(text, 'edit=allow;read=deny;bash=deny');
  assert(!JSON.stringify(server.events).includes('SECRET-TOOL-CONTENT'));
  // The private MCP directory (and nothing from the authorized folder) is cleaned up.
  const recorded = JSON.parse(await readFile(join(fx.folder, 'args.json'), 'utf8'));
  await assert.rejects(stat(recorded.args[recorded.args.indexOf('--mcp-config') + 1]));
  assert.deepEqual((await readdir(fx.folder)).sort(), ['args.json', 'pid.txt']);
});

test('Claude em modo pasta encerra se o init listar ferramenta extra; sem pasta o modo texto não muda', async t => {
  await fakeClis(t);
  const fx = await workspaceFixture();
  t.after(() => fx.dispose());
  await writeFile(join(fx.folder, 'mode.txt'), 'bash');
  const job = makeJob('claude-code', fx.entry.id);
  const server = stub(job);
  const result = await executeRemoteAgent({ request: server.request, adapter: createClaudeAdapter(undefined, { folders: true }),
    connection: job.connection, model: job.model, folders: fx.store as never, approve: async () => true });
  assert.equal(result, 'failed');
  assert.equal(server.count('approval'), 0);
  assert(!alive(Number(await readFile(join(fx.folder, 'pid.txt'), 'utf8'))), 'o processo já foi encerrado antes do resultado');
  // Text mode: no workspace, no relay, the old arguments and a private temporary directory.
  const captured: { args: string[]; options: unknown }[] = [];
  const transport = (_id: string, args: string[], _signal: AbortSignal, protocol: (...a: unknown[]) => AsyncIterable<string>, options: unknown) => {
    captured.push({ args, options });
    return protocol(() => {}, (async function* () {
      yield { type: 'system', subtype: 'init', session_id: 's', tools: [] };
      yield { type: 'result', session_id: 's', uuid: 'b', subtype: 'success', is_error: false };
    })());
  };
  const plain = createClaudeAdapter(transport);
  for await (const part of plain.start({ model: 'm', prompt: 'p', signal: new AbortController().signal, beforeSend: async () => {} })) assert(!part);
  assert.deepEqual(captured[0].args, ['-p', '--verbose', '--output-format', 'stream-json', '--include-partial-messages',
    '--model', 'm', '--tools', '', '--permission-mode', 'dontAsk', '--disable-slash-commands',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--no-session-persistence']);
  assert.equal(captured[0].options, undefined);
  assert.deepEqual(plain.capabilities(), ['detect', 'auth.status', 'chat.text', 'cancel']);
  assert(createClaudeAdapter(undefined, { folders: true }).capabilities().includes('approval.relay'));
  await assert.rejects(async () => { for await (const part of plain.start({ model: 'm', prompt: 'p', signal: new AbortController().signal,
    beforeSend: async () => {}, workspace: { root: fx.folder }, requestApproval: async () => true })) assert(!part); });
});

test('Codex em modo pasta: fileChange dentro é aceito após aprovação, fora e comando são recusados', async t => {
  await fakeClis(t);
  const fx = await workspaceFixture();
  t.after(() => fx.dispose());
  const job = makeJob('codex', fx.entry.id);
  const server = stub(job);
  const result = await executeRemoteAgent({ request: server.request, adapter: createCodexAdapter(undefined, { folders: true }),
    connection: job.connection, model: job.model, folders: fx.store as never, approve: async () => true });
  assert.equal(result, 'completed');
  assert.equal(server.count('approval'), 1);
  assert.equal(server.calls.find(call => call.path === 'approval')!.data.kind, 'write');
  assert.equal(server.events.filter(event => event.action === 'text').map(event => event.text).join(''),
    'i1=accept;i2=decline;cmd=decline;ghost=decline');
  const thread = JSON.parse(await readFile(join(fx.folder, 'thread.json'), 'utf8'));
  assert.deepEqual(thread, { model: 'small', ephemeral: true, cwd: fx.folder, sandbox: 'workspace-write', approvalPolicy: 'untrusted' });
});

test('Codex em modo pasta recusa a decisão negada e encerra diante de requisição desconhecida', async t => {
  await fakeClis(t);
  const fx = await workspaceFixture();
  t.after(() => fx.dispose());
  const denied = makeJob('codex', fx.entry.id);
  const deniedServer = stub(denied, { decision: () => Response.json({ decision: 'deny' }) });
  assert.equal(await executeRemoteAgent({ request: deniedServer.request, adapter: createCodexAdapter(undefined, { folders: true }),
    connection: denied.connection, model: denied.model, folders: fx.store as never, approve: async () => true }), 'completed');
  assert.equal(deniedServer.events.find(event => event.action === 'text')!.text, 'i1=decline;i2=decline;cmd=decline;ghost=decline');
  await writeFile(join(fx.folder, 'mode.txt'), 'unknown');
  const job = makeJob('codex', fx.entry.id);
  const server = stub(job);
  assert.equal(await executeRemoteAgent({ request: server.request, adapter: createCodexAdapter(undefined, { folders: true }),
    connection: job.connection, model: job.model, folders: fx.store as never, approve: async () => true }), 'failed');
  assert.equal(server.count('approval'), 0);
  // Text mode keeps the read-only thread and refuses any server request.
  const captured: unknown[] = [];
  const transport = (_id: string, _args: string[], _signal: AbortSignal, protocol: (...a: unknown[]) => AsyncIterable<string>, options: unknown) => {
    captured.push(options);
    return protocol((message: unknown) => captured.push(message), (async function* () {
      yield { id: 1, result: { userAgent: 'f', codexHome: 'h', platformFamily: 'unix', platformOs: 'linux' } };
      yield { id: 4, result: { data: [], nextCursor: null } };
      yield { id: 2, result: { thread: { id: 'thread' }, model: 'm', sandbox: { type: 'readOnly' }, approvalPolicy: 'untrusted' } };
      yield { id: 7, method: 'item/fileChange/requestApproval', params: {} };
    })());
  };
  await assert.rejects(async () => { for await (const part of createCodexAdapter(transport).start({ model: 'm', prompt: 'p',
    signal: new AbortController().signal, beforeSend: async () => {} })) assert(!part); });
  assert.equal(captured[0], undefined);
  assert(captured.some(message => String(JSON.stringify(message)).includes('"sandbox":"read-only"')));
});

// ---- Real server --------------------------------------------------------------------------------

test('servidor real: a aprovação de uma tentativa não vale em outra, e revogar a pasta mata o processo filho', async t => {
  await fakeClis(t);
  const fx = await workspaceFixture();
  const db = await openDatabase();
  const relays = new Set(['codex@1.0']);
  const server = createTalkByteServer(db, undefined, undefined, relays);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); server.close(); await db.close(); await fx.dispose(); });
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
  const machine = async () => {
    const bearer = randomBytes(32).toString('base64url');
    const { rows: [{ id }] } = await db.query<{ id: string }>(
      "INSERT INTO device(name,token_hash,workspace_id) VALUES ('PC',$1,$2) RETURNING id", [hashToken(bearer), workspace]);
    const connection = await announce(db, id, new URLSearchParams({ adapter: 'codex', version: '1.0', model: 'small', instance: 'i' + id.slice(0, 8),
      contractVersion: '3', auth: 'ok', capabilities: 'detect,auth.status,chat.text,approval.relay' }), relays);
    assert(connection && await manageConnection(db, owner, workspace, connection, 'connect', hash));
    return { id, bearer, connection };
  };
  const pcA = await machine();
  const pcB = await machine();
  assert.equal((await bridge(pcA.bearer)('folders', { folders: JSON.stringify([{ id: fx.entry.id, label: fx.entry.label }]) })).status, 204);
  const start = (device: { id: string; connection: string }, extra: Record<string, string> = {}) =>
    web('POST', `/agent/start?workspace=${workspace}`, token, { selection: `${device.id}|small|${device.connection}`, prompt: 'texto fictício', ...extra });
  assert.equal((await start(pcA, { folder: fx.entry.id })).status, 303);
  assert.equal((await start(pcB)).status, 303);

  // Attempt B is taken and dispatched by hand, like a second Bridge would.
  const b = bridge(pcB.bearer);
  const nextB = await b('next', { model: 'small', connection: pcB.connection });
  const jobB = await nextB.json() as { id: string };
  const scopeB = { id: jobB.id, connection: pcB.connection, operation: 'agent.text.generate', model: 'small' };
  const grantB = await (await b('grant', scopeB)).json() as { token: string };
  assert.equal((await b('dispatch', { ...scopeB, token: grantB.token })).status, 204);

  await writeFile(join(fx.folder, 'mode.txt'), 'sleep');
  let approvalId = '';
  const probes: number[] = [];
  const toServer = bridge(pcA.bearer);
  const probe = async () => { probes.push((await b('decision', { id: jobB.id, connection: pcB.connection, approval: approvalId })).status); };
  const request = async (path: string, data: Record<string, string>) => {
    const response = await toServer(path, data);
    if (path === 'approval' && response.status === 201) {
      approvalId = (await response.clone().json() as { approval: string }).approval;
      await probe();
    }
    return response;
  };
  let allowed: boolean | undefined;
  const spawnAdapter = {
    id: 'codex', capabilities: () => ['approval.relay'],
    async *start(req: { signal: AbortSignal; requestApproval: Relay; workspace: { root: string } }) {
      yield* exchange('claude-code', [], req.signal, async function* (_send: unknown, frames: AsyncIterable<unknown>) {
        allowed = await req.requestApproval({ ref: 'r1', kind: 'read', tool: 'Leitura', paths: ['a.txt'] });
        yield 'aprovado';
        for await (const frame of frames) void frame;
      }, { cwd: req.workspace.root });
    }
  };
  // The fake CLI (mode "sleep") prints its init and sleeps until the watchdog kills it.
  const finished = executeRemoteAgent({ request, adapter: spawnAdapter, model: 'small', connection: pcA.connection,
    folders: fx.store as never, approve: async () => true });

  let card: { id: string; attempt: string } | undefined;
  for (let i = 0; i < 100 && !card; i++) {
    card = ((await (await web('GET', `/agent/approvals?workspace=${workspace}`, token)).json()) as { id: string; attempt: string }[])[0];
    if (!card) await sleep(50);
  }
  assert(card);
  assert.notEqual(card.attempt, jobB.id);
  await probe();
  assert.equal(card.id, approvalId);
  const decided = await web('POST', `/agent/decide?workspace=${workspace}`, token, { id: card.id, attempt: card.attempt, choice: 'allow' });
  assert.equal(decided.status, 200);
  await probe();
  const pid = Number(await waitFor(join(fx.folder, 'pid.txt')));
  for (let i = 0; i < 100 && allowed === undefined; i++) await sleep(50);
  assert.equal(allowed, true);
  assert(probes.length >= 3 && probes.every(status => status !== 200), 'a decisão de A nunca é entregue a B: ' + probes);
  assert(alive(pid));

  const revoke = await web('POST', `/integrations?workspace=${workspace}`, token, { id: fx.entry.id, action: 'revoke-folder', confirm: 'yes' });
  assert.equal(revoke.status, 303);
  const elapsed = await dies(pid, 3000);
  assert(elapsed >= 0 && elapsed <= 2500, 'o filho deve morrer logo após a revogação: ' + elapsed);
  assert.equal(await finished, 'revoked');
});
