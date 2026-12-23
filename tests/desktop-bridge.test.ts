import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { startDesktop } from '../apps/web/src/desktop.ts';
import { confirmationDocument, createBridgeSupervisor, parseAction, parseSettings, trustedSender, visible,
  type BridgeHost, type BridgeStatus, type Child, type Confirmation, type Settings } from '../apps/web/src/desktop-bridge.ts';

async function until(ready: () => boolean | Promise<boolean>, what = 'condição') {
  for (let index = 0; index < 600 && !await ready(); index++) await wait(25);
  assert(await ready(), 'não convergiu: ' + what);
}

test('IPC: só ações e formatos conhecidos, só o quadro principal da origem local', () => {
  assert.deepEqual(parseAction({ action: 'status' }), { action: 'status' });
  assert.deepEqual(parseAction({ action: 'link', value: 'a'.repeat(43) }), { action: 'link', value: 'a'.repeat(43) });
  for (const bad of [null, 'status', [], {}, { action: 'approve' }, { action: 'token' }, { action: 'status', value: 'x' },
    { action: 'link', value: 'curto' }, { action: 'link', value: 'a'.repeat(43), origin: 'http://outro.test' },
    { action: 'model', value: 'x'.repeat(101) }, { action: 'model', value: 5 }, { action: 'enabled', value: 'sim' },
    { action: 'set-consent', value: '../x' }, { action: 'exec', value: 'cmd.exe' }]) {
    assert.equal(parseAction(bad), undefined, JSON.stringify(bad));
  }
  const origin = 'http://127.0.0.1:41000';
  assert(trustedSender(origin + '/devices', origin, true));
  assert(!trustedSender(origin + '/devices', origin, false));
  for (const url of [undefined, 'data:text/html,x', 'http://127.0.0.1:41001/', origin + '.evil.test/', 'https://example.test/']) {
    assert(!trustedSender(url, origin, true), String(url));
  }
  assert(!trustedSender(origin + '/', undefined, true));
  assert.deepEqual(parseSettings('{lixo'), { model: '', enabled: true, consent: '' });
  assert.deepEqual(parseSettings('{"model":"m","enabled":false,"consent":"<x>","extra":1}'), { model: 'm', enabled: false, consent: '' });
});

test('janela de confirmação: texto remoto é inerte e legível, sem script', () => {
  const hostile = '</pre><a href="https://decision.invalid/accept">ok</a><script>x()</script>\u202e\u200b\u001b[2J\nlinha';
  assert.equal(visible('a\u202eb\nc'), 'a\\u202eb\nc');
  const html = confirmationDocument({ title: 'T', intro: '<img src=x>', text: visible(hostile), accept: 'Sim', reject: 'Não' }, 'hash');
  assert(!html.includes('<script'));
  assert(!html.includes('<img'));
  assert.equal(html.match(/href="https:\/\/decision\.invalid\/accept"/g)?.length, 1);
  assert(!/[\u202e\u200b\u001b]/.test(html));
  assert.match(html, /default-src 'none'/);
});

function fakeChild() {
  const sent: Record<string, unknown>[] = [];
  let message: (value: unknown) => void = () => {};
  let exit = () => {};
  let killed = false;
  const child: Child = {
    postMessage: value => { sent.push(value as Record<string, unknown>); },
    on: (_event, listener) => { message = listener; },
    once: (_event, listener) => { exit = listener; },
    kill: () => { killed = true; exit(); }
  };
  return { child, sent, emit: (value: unknown) => message(value), exit: () => exit(), killed: () => killed };
}

function host(overrides: Partial<BridgeHost> = {}) {
  const children: ReturnType<typeof fakeChild>[] = [];
  const saved: Settings[] = [];
  const value: BridgeHost = {
    fork: () => { const next = fakeChild(); children.push(next); return next.child; },
    confirm: async () => false, settings: parseSettings(undefined), save: settings => saved.push(settings),
    computer: 'PC', delays: [1, 1, 1], ...overrides
  };
  return { supervisor: createBridgeSupervisor(value), children, saved };
}

test('ciclo de vida: só inicia com algo ligado, reinício limitado, encerramento sem órfão', async () => {
  const idle = host();
  idle.supervisor.connect({ origin: 'http://127.0.0.1:1', key: 'k' }, false);
  assert.equal(idle.children.length, 0);
  await idle.supervisor.close();

  const linked = host();
  linked.supervisor.connect({ origin: 'http://127.0.0.1:1', key: 'k' }, true);
  assert.equal(linked.children[0].sent[0].type, 'configure');
  for (let index = 0; index < 3; index++) {
    linked.children[index].exit();
    await until(() => linked.children.length === index + 2, 'reinício');
  }
  linked.children[3].exit();
  await wait(30);
  assert.equal(linked.children.length, 4);
  assert.equal((await linked.supervisor.handle({ action: 'status' })).status?.state, 'starting');
  // "status" religa só o processo que não existe; o limite zera quando a pessoa pede para tentar de novo.
  const count = linked.children.length;
  await linked.supervisor.handle({ action: 'enabled', value: true });
  const last = linked.children.at(-1)!;
  assert.equal(linked.children.length, count);
  const closing = linked.supervisor.close();
  assert.equal(last.sent.at(-1)!.type, 'stop');
  await closing;
  assert(last.killed(), 'processo que não respondeu ao stop é morto');
  assert.equal(linked.children.length, count);
});

test('aprovação e pareamento só com o clique na janela do aplicativo', async () => {
  const asked: { request: Confirmation; signal: AbortSignal; answer: (value: boolean) => void }[] = [];
  const h = host({ confirm: (request, signal) => new Promise(answer => asked.push({ request, signal, answer })) });
  h.supervisor.connect({ origin: 'http://127.0.0.1:1', key: 'k' }, false);
  const first = h.supervisor.handle({ action: 'link', value: 'a'.repeat(43) });
  // Segundo pedido enquanto a janela está aberta: recusado sem abrir outra.
  assert.equal((await h.supervisor.handle({ action: 'link', value: 'b'.repeat(43) })).error, 'Nada foi ligado.');
  assert.equal(asked.length, 1);
  asked[0].answer(false);
  assert.equal((await first).error, 'Nada foi ligado.');
  assert.equal(h.children.length, 0);
  assert.match((await h.supervisor.handle({ action: 'model', value: 'qualquer' })).error!, /indisponível/);

  const second = h.supervisor.handle({ action: 'link', value: 'c'.repeat(43) });
  asked[1].answer(true);
  await until(() => h.children[0]?.sent.some(item => item.type === 'pair') ?? false, 'pareamento');
  const child = h.children[0];
  const pair = child.sent.find(item => item.type === 'pair')!;
  child.emit({ type: 'result', id: pair.id, error: 'code' });
  assert.match((await second).error!, /venceu/);

  const job = { device: 'PC', model: 'm', prompt: 'oi', expiresAt: Date.now() + 60_000 };
  child.emit({ type: 'approval', id: 1, job });
  assert.equal(asked[2].request.text, 'oi');
  asked[2].answer(false);
  await until(() => child.sent.some(item => item.type === 'decision'));
  assert.equal(child.sent.at(-1)!.approved, false);
  // O processo caiu com a janela aberta: ela fecha e nenhuma decisão vai a ninguém.
  child.emit({ type: 'approval', id: 2, job });
  child.exit();
  assert(asked[3].signal.aborted);
  asked[3].answer(true);
  await wait(20);
  assert(!h.children.some(item => item.sent.some(message => message.type === 'decision' && message.id === 2)));
  await h.supervisor.close();
});

test('app instalado de ponta a ponta: ligar, aprovar, responder, recusar, revogar (Ollama falso)', { timeout: 90000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'TalkByte Início é '));
  const directory = join(root, 'bridge');
  process.env.TALKBYTE_BRIDGE_DIR = directory;
  const { createAppAgent } = await import(pathToFileURL(join(process.cwd(), 'apps/bridge/app-agent.mjs')).href);
  const { createOllamaAdapter } = await import(pathToFileURL(join(process.cwd(), 'apps/bridge/adapters/ollama.mjs')).href);
  const prompts: string[] = [];
  let online = true;
  const ollama = createServer((req, res) => {
    if (!online) return void res.writeHead(500).end('{}');
    if (req.url === '/api/version') return void res.end('{"version":"0.0.0-fake"}');
    if (req.url === '/api/tags') {
      return void res.end(JSON.stringify({ models: [{ name: 'falso:latest', model: 'falso:latest', size: 1, digest: 'a'.repeat(64), details: { format: 'gguf' } }] }));
    }
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      prompts.push(JSON.parse(body).messages[0].content);
      res.end('{"message":{"content":"resposta falsa"},"done":false}\n{"done":true,"eval_count":2}\n');
    });
  });
  ollama.listen(0, '127.0.0.1');
  await once(ollama, 'listening');
  const port = (ollama.address() as { port: number }).port;
  const transport = (url: URL, options: RequestInit) => fetch(new URL(url.pathname, `http://127.0.0.1:${port}`), options);

  const runtime = await startDesktop(root);
  const answers: boolean[] = [];
  const windows: Confirmation[] = [];
  const agents: { receive(message: unknown): unknown }[] = [];
  const supervisor = createBridgeSupervisor({
    fork() {
      let message: (value: unknown) => void = () => {};
      let exit = () => {};
      const agent = createAppAgent({ send: (value: unknown) => message(structuredClone(value)), adapter: createOllamaAdapter({ transport }), pause: 100 });
      agents.push(agent);
      return {
        postMessage: (value: { type: string }) => { void Promise.resolve(agent.receive(structuredClone(value))).then(() => { if (value.type === 'stop') exit(); }); },
        on: (_event, listener) => { message = listener; }, once: (_event, listener) => { exit = listener; }, kill: () => exit()
      };
    },
    confirm: async request => { windows.push(request); return answers.shift() ?? false; },
    settings: parseSettings(undefined), save: () => {}, computer: 'PC sintético'
  });
  t.after(async () => {
    await supervisor.close();
    await runtime.close();
    ollama.close();
    await rm(root, { recursive: true, force: true });
  });

  const call = (path: string, cookie = '', fields?: Record<string, string>, headers: Record<string, string> = {}) => fetch(runtime.origin + path, {
    method: fields ? 'POST' : 'GET', body: fields && new URLSearchParams(fields), redirect: 'manual',
    headers: { 'X-TalkByte-Desktop': runtime.key, Origin: runtime.origin, Cookie: cookie, ...headers }
  });
  const signup = await call('/register', '', { name: 'Ana', email: 'ana@desktop.test', age: '1', password: 'synthetic-only' });
  const cookie = signup.headers.get('set-cookie')!.split(';')[0];
  const scope = '?workspace=' + (await (await call('/', cookie)).text()).match(/\/devices\?workspace=([\w-]+)/)![1];
  const devices = await (await call('/devices' + scope, cookie)).text();
  assert.match(devices, /data-desktop-bridge/);
  assert.doesNotMatch(devices, /talkbyte-bridge pair/);
  const generate = async () => (await (await call('/devices/pair' + scope, cookie, { password: 'synthetic-only' })).text()).match(/data-code="([\w-]{43})"/)![1];

  // Ligar exige a senha atual também no app: sem ela não sai código.
  const wrong = await call('/devices/pair' + scope, cookie, { password: 'synthetic-wrong' });
  assert(wrong.status >= 400);
  const refusedPage = await wrong.text();
  assert.match(refusedPage, /data-desktop-bridge/);
  assert.doesNotMatch(refusedPage, /data-code=/);

  supervisor.connect({ origin: runtime.origin, key: runtime.key }, false);
  const state = async (): Promise<BridgeStatus> => (await supervisor.handle({ action: 'status' })).status!;
  await until(async () => (await state()).state === 'unpaired', 'sem pareamento');
  assert((await state()).ollama);

  // Recusar a janela: nada é ligado.
  assert.equal((await supervisor.handle({ action: 'link', value: await generate() })).error, 'Nada foi ligado.');
  await assert.rejects(stat(join(directory, 'device.json')), { code: 'ENOENT' });
  answers.push(true);
  assert.equal((await supervisor.handle({ action: 'link', value: await generate() })).error, undefined);
  await until(async () => (await state()).state === 'ready', 'pronto');
  const stored = await readFile(join(directory, 'device.json'), 'utf8');
  const { token } = JSON.parse(stored) as { token: string };
  if (process.platform !== 'win32') {
    assert.equal((await stat(directory)).mode & 0o777, 0o700);
    assert.equal((await stat(join(directory, 'device.json'))).mode & 0o777, 0o600);
  }
  assert(!JSON.stringify(await supervisor.handle({ action: 'status' })).includes(token), 'o token nunca vai à página');

  let chat = '';
  await until(async () => {
    const list = await (await call('/agent/chats' + scope, cookie)).json() as { id: string; state: string }[];
    chat = list.find(item => item.state === 'online')?.id ?? '';
    return Boolean(chat);
  }, 'chat online');
  const page = await (await call(`/agent${scope}&chat=${chat}`, cookie)).text();
  const selection = page.match(/name="selection" value="([^"]+)"/)![1];
  const send = async (prompt: string) => await (await call('/agent/start' + scope, cookie, { selection, chat, prompt }, { Accept: 'application/json' })).json() as { events: string };
  const finished = async (events: string, state: string) => {
    const response = await call(events.replaceAll('&amp;', '&'), cookie);
    const reader = response.body!.getReader();
    let text = '';
    while (!text.includes(`"state":"${state}"`)) {
      const next = await reader.read();
      if (next.done) break;
      text += new TextDecoder().decode(next.value);
    }
    await reader.cancel();
    assert.match(text, new RegExp(`"state":"${state}"`));
    return text;
  };

  await finished((await send('pedido recusado')).events, 'denied');
  assert.equal(prompts.length, 0, 'sem aprovação nada chega ao modelo');
  answers.push(true);
  assert.match(await finished((await send('pedido aprovado')).events, 'completed'), /resposta falsa/);
  assert.deepEqual(prompts, ['pedido aprovado']);
  assert.equal(windows.at(-1)!.text, 'pedido aprovado');
  // A aprovação anterior não vale para a próxima: abre outra janela e, sem o clique, nada vai ao modelo.
  const opened = windows.length;
  await finished((await send('pedido seguinte')).events, 'denied');
  assert.equal(windows.length, opened + 1);
  assert.equal(windows.at(-1)!.text, 'pedido seguinte');
  assert.deepEqual(prompts, ['pedido aprovado']);

  // Ollama fechado: a tela explica; ao voltar, o Bridge retoma sozinho.
  online = false;
  await supervisor.handle({ action: 'enabled', value: false });
  await until(async () => (await state()).state === 'off', 'pausado');
  await supervisor.handle({ action: 'enabled', value: true });
  await until(async () => (await state()).state === 'no-ollama', 'sem ollama');
  online = true;
  await until(async () => (await state()).state === 'ready', 'ollama de volta');

  const device = selection.split('|')[0];
  assert.equal((await call('/devices/revoke' + scope, cookie, { id: device })).status, 303);
  await until(async () => (await state()).state === 'revoked', 'revogado');
  answers.push(true);
  assert.equal((await supervisor.handle({ action: 'link', value: await generate() })).error, undefined);
  await until(async () => (await state()).state === 'ready', 'religado');
  answers.push(true);
  await supervisor.handle({ action: 'unlink' });
  await until(async () => (await state()).state === 'unpaired', 'desligado');
  await assert.rejects(stat(join(directory, 'device.json')), { code: 'ENOENT' });
});
