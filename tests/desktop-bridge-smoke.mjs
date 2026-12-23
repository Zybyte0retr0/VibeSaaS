// Fumaça do app empacotado com o Bridge: liga o computador, aprova e recusa na janela do aplicativo, recebe a resposta, recebe um
// aviso de limite com notificação e encerra sem deixar processo. Ollama FALSO em 127.0.0.1:11434 (a porta precisa estar livre);
// nenhum modelo real, perfil temporário vazio. Falha se o app pedir qualquer endereço fora do loopback.
// Uso: xvfb-run -a node tests/desktop-bridge-smoke.mjs <executável TalkByte> [pasta-para-prints]
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const windows = process.platform === 'win32';
const executable = process.argv[2] && resolve(process.argv[2]);
if (!executable) { console.error('Informe o executável do TalkByte.'); process.exit(2); }
const shots = process.argv[3] && resolve(process.argv[3]);
if (shots) await mkdir(shots, { recursive: true });

const prompts = [];
const output = []; // tudo que o app escreve no terminal, para provar que não há credencial
const secrets = [];
const ollama = createServer((req, res) => {
  if (req.url === '/api/version') return void res.end('{"version":"0.0.0-falso"}');
  if (req.url === '/api/tags') {
    return void res.end(JSON.stringify({ models: [{ name: 'falso:latest', model: 'falso:latest', size: 1, digest: 'a'.repeat(64), details: { format: 'gguf' } }] }));
  }
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    prompts.push(JSON.parse(body).messages[0].content);
    res.end('{"message":{"content":"Resposta do modelo FALSO de teste."},"done":false}\n{"done":true,"eval_count":6}\n');
  });
});
ollama.listen(11434, '127.0.0.1');
await once(ollama, 'listening');

// Proxy de vigia: o Chromium não usa proxy para loopback, então tudo que chegar aqui é um pedido a terceiros. É recusado e anotado.
const outside = [];
const proxy = createServer((req, res) => { outside.push(req.url); res.writeHead(403).end(); });
proxy.on('connect', (req, socket) => { outside.push(req.url); socket.on('error', () => {}); socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); });
proxy.listen(0, '127.0.0.1');
await once(proxy, 'listening');

const home = windows ? undefined : await mkdtemp(join(tmpdir(), 'tb-smoke-'));
// No Linux o HOME temporário já isola o perfil (XDG_CONFIG_HOME) e permite reabrir o app com os mesmos dados. No Windows, onde
// isso não vale, usa o perfil de teste do app, que só aceita diretório vazio (por isso a reabertura não é ensaiada lá).
const profile = windows ? await mkdtemp(join(tmpdir(), 'tb-smoke-profile-')) : join(home, 'config');
const root = !windows && process.getuid() === 0;
const env = windows ? { ...process.env } : {
  HOME: home, XDG_CONFIG_HOME: join(home, 'config'), PATH: process.env.PATH, LANG: 'C.UTF-8',
  ...(process.env.DISPLAY ? { DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY } : {})
};

// Processos do pacote ainda vivos (Linux): para provar que nada fica órfão.
async function alive() {
  if (windows) return 0;
  let count = 0;
  for (const pid of await readdir('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    const command = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
    if (command.startsWith(dirname(executable))) count++;
  }
  return count;
}

function launch() {
  const app = spawn(executable, ['--remote-debugging-pipe', ...(windows ? ['--talkbyte-test-profile=' + profile] : []), '--force-device-scale-factor=2',
    `--proxy-server=http://127.0.0.1:${proxy.address().port}`,
    ...(root ? ['--no-sandbox'] : [])], { cwd: home ?? process.cwd(), env, stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });
  for (const stream of [app.stdout, app.stderr]) stream.setEncoding('utf8').on('data', chunk => output.push(chunk));
  const pending = new Map();
  const state = { app, exited: once(app, 'exit'), key: '', problems: [] };
  let buffer = '';
  let id = 0;
  app.stdio[3].on('error', () => {});
  app.stdio[4].setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf('\0')) >= 0;) {
      const packet = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (packet.id) { pending.get(packet.id)?.(packet); pending.delete(packet.id); continue; }
      const { method, params } = packet;
      state.key ||= params?.headers?.['X-TalkByte-Desktop'] ?? '';
      if (method === 'Runtime.exceptionThrown') state.problems.push('exceção: ' + (params.exceptionDetails?.exception?.description ?? '').slice(0, 200));
      if (method === 'Runtime.consoleAPICalled' && params.type === 'error') state.problems.push('console.error');
      if (method === 'Network.responseReceived' && params.response.status >= 400) state.problems.push(`HTTP ${params.response.status} ${params.response.url}`);
    }
  });
  state.call = (method, params = {}, sessionId) => new Promise((resolveCall, reject) => {
    const request = ++id;
    const timer = setTimeout(() => reject(new Error('sem resposta: ' + method)), 10000);
    pending.set(request, packet => {
      clearTimeout(timer);
      if (packet.error) reject(new Error(packet.error.message));
      else resolveCall(packet.result);
    });
    app.stdio[3].write(JSON.stringify({ id: request, method, params, sessionId }) + '\0');
  });
  return state;
}

async function until(description, probe, limit = 40000) {
  const stop = Date.now() + limit;
  for (;;) {
    const value = await probe().catch(() => undefined);
    if (value) return value;
    if (Date.now() > stop) throw new Error('Tempo esgotado: ' + description);
    await delay(200);
  }
}

async function attach(state, match, description) {
  const target = await until(description, async () => (await state.call('Target.getTargets')).targetInfos.find(item => item.type === 'page' && match(item)), 60000);
  const { sessionId } = await state.call('Target.attachToTarget', { targetId: target.targetId, flatten: true });
  const call = (method, params) => state.call(method, params, sessionId);
  const evaluate = async expression => {
    const reply = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (reply.exceptionDetails) throw new Error('erro na página: ' + expression.slice(0, 80));
    return reply.result.value;
  };
  const shot = async name => {
    if (!shots) return;
    await delay(300);
    const { data } = await call('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(shots, name + '.png'), Buffer.from(data, 'base64'));
  };
  return { call, evaluate, shot };
}

const step = name => console.log('ok     ' + name);

async function confirmWindow(state, title, decision, name) {
  const dialog = await attach(state, item => item.url.startsWith('data:') && item.title === title, 'janela "' + title + '"');
  await delay(900);
  if (name) await dialog.shot(name);
  const point = await dialog.evaluate(`(() => { const r = document.querySelector('a[href$="/${decision}"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await dialog.call('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 }).catch(() => {});
  }
  await until('janela fechar', async () => !(await state.call('Target.getTargets')).targetInfos.some(item => item.title === title));
}

async function open(state) {
  const page = await attach(state, item => item.url.startsWith('http://127.0.0.1:'), 'janela do app');
  for (const domain of ['Runtime', 'Network', 'Page']) await page.call(domain + '.enable', {});
  await until('tela de entrada', () => page.evaluate(`!!document.querySelector('form[action="/login"]')`), 60000);
  const visit = async path => {
    await page.evaluate(`location.assign(${JSON.stringify(path)})`);
    await delay(300);
    await until(path, () => page.evaluate(`document.readyState === 'complete' && location.pathname === ${JSON.stringify(path.split('?')[0])}`));
  };
  return { ...page, visit };
}

const email = `fumaca-${randomBytes(4).toString('hex')}@example.test`;
const password = 'fumaca-' + randomBytes(9).toString('hex');
const fill = (action, fields) => `{ const form = [...document.forms].find(item => item.getAttribute('action') === ${JSON.stringify(action)});
  for (const [name, value] of Object.entries(${JSON.stringify(fields)})) { const field = form.elements.namedItem(name); if (field.type === 'checkbox') field.checked = true; else field.value = value; }
  form.requestSubmit(); true; }`;

let state;
let failure;
try {
  state = launch();
  let page = await open(state);
  await page.evaluate(`document.querySelector('a[href="/register"]').click()`);
  await until('cadastro', () => page.evaluate('!!document.querySelector("[name=name]")'));
  await page.evaluate(fill('/register', { name: 'Fumaça', email, password, age: '1' }));
  await until('workspace', () => page.evaluate('!!document.querySelector(".composer")'));
  const devices = await page.evaluate(`document.querySelector('a[href^="/devices?"]')?.getAttribute('href') ?? '/devices?workspace=' + new URLSearchParams(document.querySelector('a[href*="workspace="]').getAttribute('href').split('?')[1]).get('workspace')`);
  const scope = devices.slice(devices.indexOf('?'));
  step('cadastro');

  if (await page.evaluate(`typeof window.talkbyteDesktop !== 'object' || typeof window.require !== 'undefined' || typeof window.process !== 'undefined'`)) throw new Error('ponte ausente ou Node exposto');
  await page.visit(devices);
  await until('estado sem pareamento', () => page.evaluate(`document.querySelector('[data-desktop-status]').textContent.includes('ainda não está ligado')`));
  await page.shot('01-dispositivos-antes');
  // Negativo: a página não chama as rotas do Bridge nem passa argumentos fora do formato.
  if (await page.evaluate(`fetch('/api/bridge/v1/agent/next', { method: 'POST' }).then(() => true, () => false)`)) throw new Error('a página alcançou a API do Bridge');
  if (!await page.evaluate(`window.talkbyteDesktop.link('x').then(() => false, () => true)`)) throw new Error('código malformado aceito');
  step('ponte mínima e API do Bridge bloqueada para a página');

  await page.evaluate(`{ const form = document.querySelector('[data-desktop-link]'); form.elements.password.value = ${JSON.stringify(password)}; form.requestSubmit(); true; }`);
  await confirmWindow(state, 'Ligar este computador?', 'reject');
  await until('recusa', () => page.evaluate(`document.querySelector('[data-desktop-error]')?.textContent.includes('Nada foi ligado')`));
  step('recusar o pareamento não liga nada');
  await page.visit(devices);
  await until('botão ligar', () => page.evaluate(`!document.querySelector('[data-desktop-link]').hidden`));
  await page.evaluate(`{ const form = document.querySelector('[data-desktop-link]'); form.elements.password.value = ${JSON.stringify(password)}; form.requestSubmit(); true; }`);
  await confirmWindow(state, 'Ligar este computador?', 'accept', '02-confirmar-ligar');
  await until('IA ligada', () => page.evaluate(`document.querySelector('[data-desktop-status]').textContent.startsWith('IA ligada')`));
  if (await page.evaluate(`document.querySelector('[data-desktop-link]').offsetParent !== null`)) throw new Error('botão de ligar visível com o computador ligado');
  await page.shot('03-dispositivos-ligado');
  step('ligar este computador');

  const chat = await until('chat online', () => page.evaluate(`fetch('/agent/chats${scope}').then(r => r.json()).then(list => list.find(item => item.state === 'online')?.id)`));
  await page.visit('/agent' + scope + '&chat=' + chat);
  const say = text => page.evaluate(`{ const form = document.querySelector('[data-composer]'); form.elements.prompt.value = ${JSON.stringify(text)}; form.requestSubmit(); true; }`);
  const title = 'Enviar mensagem à IA deste computador?';
  await say('Pedido que será recusado');
  await confirmWindow(state, title, 'reject');
  await until('recusada', () => page.evaluate(`document.body.textContent.includes('Recusada')`));
  if (prompts.length) throw new Error('o modelo recebeu um pedido sem aprovação');
  step('recusar: nada chega ao modelo');
  await page.visit('/agent' + scope + '&chat=' + chat);
  await say('Olá, modelo de teste');
  await confirmWindow(state, title, 'accept', '04-aprovar-mensagem');
  await until('resposta', () => page.evaluate(`document.body.textContent.includes('Resposta do modelo FALSO de teste.')`));
  if (prompts.join('|') !== 'Olá, modelo de teste') throw new Error('pedido inesperado no modelo');
  await page.shot('05-chat-com-resposta');
  step('aprovar: resposta no chat');

  await page.visit('/settings/notifications');
  await page.evaluate(`document.querySelector('[data-notify]').click()`);
  await until('consentimento', () => page.evaluate(`document.querySelector('[data-notify]').textContent.startsWith('Desativar')`));
  await page.shot('06-notificacoes');
  await page.visit('/agent' + scope + '&room=limits');
  await page.evaluate(`{ window.__alerts = []; const Native = window.Notification; window.Notification = class extends Native { constructor(title, options) { super(title, options); window.__alerts.push(title + '|' + options.body); } }; true; }`);
  const device = JSON.parse(await readFile(join(profile, 'TalkByte', 'bridge', 'device.json'), 'utf8'));
  if (!windows && ((await stat(join(profile, 'TalkByte', 'bridge', 'device.json'))).mode & 0o777) !== 0o600) throw new Error('permissão da credencial');
  secrets.push(device.token, password);
  const origin = await page.evaluate('location.origin');
  for (const [index, value] of ['limited', 'available'].entries()) {
    const reply = await fetch(origin + '/api/bridge/v1/agent/limit', { method: 'POST',
      headers: { 'X-TalkByte-Desktop': state.key, Authorization: 'Bearer ' + device.token },
      body: new URLSearchParams({ provider: 'ollama', model: 'falso:latest', state: value, cycle: '1', observedAt: String(Date.now() - 1000 + index) }) });
    if (reply.status !== 204) throw new Error('observação de limite recusada: ' + reply.status);
  }
  const alerts = await until('notificação', () => page.evaluate('window.__alerts.length ? window.__alerts.join() : ""'));
  if (alerts !== 'TalkByte|Há um novo aviso das IAs') throw new Error('notificação com conteúdo inesperado: ' + alerts);
  await page.shot('07-sala-de-avisos');
  step('aviso de limite na sala e notificação sem conteúdo');

  if (state.problems.length) throw new Error(state.problems.join('; '));
  await page.call('Page.close', {}).catch(() => {});
  const [code] = await Promise.race([state.exited, delay(20000).then(() => { throw new Error('o app não encerrou'); })]);
  if (code !== 0) throw new Error('código de saída ' + code);
  await delay(1500);
  if (await alive()) throw new Error('processo órfão após fechar');
  step('fechar sem processo órfão');
  if (windows) throw undefined;

  state = launch();
  page = await open(state);
  await page.evaluate(fill('/login', { email, password }));
  await until('workspace', () => page.evaluate('!!document.querySelector(".composer")'));
  await page.visit(devices);
  await until('Bridge de volta', () => page.evaluate(`document.querySelector('[data-desktop-status]').textContent.startsWith('IA ligada')`));
  await page.visit('/settings/notifications');
  await until('consentimento lembrado', () => page.evaluate(`document.querySelector('[data-notify]').textContent.startsWith('Desativar')`));
  step('reabrir: continua ligado e com o consentimento');
  await page.visit(devices);
  const revoked = await page.evaluate(`{ const id = document.querySelector('form[action^="/devices/revoke"] input[name=id]').value;
    fetch('/devices/revoke${scope}', { method: 'POST', body: new URLSearchParams({ id }) }).then(reply => reply.ok); }`);
  if (!revoked) throw new Error('revogação recusada');
  await page.visit(devices);
  await until('aviso de revogado', () => page.evaluate(`document.querySelector('[data-desktop-status]').textContent.includes('foi revogado')`));
  await page.shot('08-dispositivo-revogado');
  step('dispositivo revogado: aviso na tela');
  state.app.kill('SIGKILL');
  await state.exited;
  await until('filhos encerrarem após o processo principal morrer', async () => !await alive(), 15000);
  step('processo principal morto: nenhum órfão');
} catch (error) {
  // `throw undefined`: fim antecipado no Windows, sem falha.
  failure = error;
} finally {
  if (state && state.app.exitCode === null && !state.app.signalCode) { state.app.kill('SIGKILL'); await state.exited; }
  ollama.close();
  ollama.closeAllConnections();
  proxy.close();
  proxy.closeAllConnections();
  // A credencial só pode estar no arquivo dela; a senha, em lugar nenhum (o perfil inclui o banco e os arquivos do Chromium).
  const leaked = secrets.filter(secret => output.join('').includes(secret));
  for (const entry of await readdir(profile, { recursive: true, withFileTypes: true }).catch(() => [])) {
    if (!entry.isFile() || entry.name === 'device.json') continue;
    const content = await readFile(join(entry.parentPath, entry.name)).catch(() => Buffer.alloc(0));
    leaked.push(...secrets.filter(secret => content.includes(secret)));
  }
  if (leaked.length) failure ??= new Error('credencial ou senha fora do lugar');
  else if (secrets.length) console.log('ok     nenhuma credencial na saída do app nem nos arquivos do perfil');
  if (home) await rm(home, { recursive: true, force: true });
  if (windows) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
// Vale para a execução inteira, inclusive a inicialização das duas aberturas.
if (outside.length) failure ??= new Error('pedidos fora do loopback: ' + [...new Set(outside)].join(', '));
else console.log('ok     nenhum pedido fora do loopback');
if (failure) console.log('FALHOU ' + failure.message + (state?.problems.length ? ' · ' + state.problems.join('; ') : ''));
console.log(failure ? 'FALHOU' : 'PASSOU');
process.exit(failure ? 1 : 0);
