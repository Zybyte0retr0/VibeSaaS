// Roteiro de fumaça do Electron: cadastro, saída, login e abertura de Dashboard, Mensagens diretas,
// Feed, Comunidades, Skills e Configurações, sem erro de console, exceção nem resposta HTTP 4xx/5xx.
// Uso: node tests/desktop-smoke.mjs <executável TalkByte>
// Cria um perfil temporário vazio dentro de os.tmpdir() e o entrega ao app por --talkbyte-test-profile (aceito só
// nesse caso); o perfil do usuário nunca é tocado e o diretório é apagado ao fim. No Linux use xvfb-run ou um
// namespace sem rede. Dados fictícios, nada é enviado à rede.
// Opcionais (Linux): TALKBYTE_SMOKE_DISPLAY=1 usa o servidor gráfico real (DISPLAY/WAYLAND_DISPLAY) em vez do ozone headless;
// TALKBYTE_SMOKE_SHOTS=<dir> grava um PNG da página em cada etapa; TALKBYTE_SMOKE_VERBOSE=1 mostra o stderr do app.
// TALKBYTE_OZONE e TALKBYTE_GPU passam ao app (lançador talkbyte-launcher.sh aceito como executável).
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const windows = process.platform === 'win32';
const executable = process.argv[2] && resolve(process.argv[2]);
if (!executable) { console.error('Informe o executável do TalkByte.'); process.exit(2); }

const home = windows ? undefined : await mkdtemp(join(tmpdir(), 'tb-smoke-'));
const profile = await mkdtemp(join(tmpdir(), 'tb-smoke-profile-'));
const suffix = randomBytes(4).toString('hex');
const email = `fumaca-${suffix}@example.test`;
const password = 'fumaca-' + randomBytes(9).toString('hex');
// Como root (contêiner de CI) o Chromium exige --no-sandbox; em conta comum a sandbox permanece ligada.
const root = !windows && process.getuid() === 0;
const display = !windows && process.env.TALKBYTE_SMOKE_DISPLAY === '1';
const shots = process.env.TALKBYTE_SMOKE_SHOTS;
const args = ['--remote-debugging-pipe', '--talkbyte-test-profile=' + profile, ...(windows || display ? [] : ['--ozone-platform=headless']), ...(root ? ['--no-sandbox'] : [])];
const env = windows ? { ...process.env } : {
  HOME: home, XDG_CONFIG_HOME: join(home, 'config'), PATH: process.env.PATH, LANG: 'C.UTF-8',
  ...Object.fromEntries(['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'TALKBYTE_OZONE', 'TALKBYTE_GPU', 'LD_LIBRARY_PATH']
    .filter(name => process.env[name]).map(name => [name, process.env[name]]))
};
const app = spawn(executable, args, { cwd: home ?? process.cwd(), env, stdio: ['ignore', 'ignore', process.env.TALKBYTE_SMOKE_VERBOSE === '1' ? 'inherit' : 'ignore', 'pipe', 'pipe'] });
const exited = once(app, 'exit');
app.stdio[3].on('error', () => {});

let id = 0;
let sessionId;
let buffer = '';
const problems = [];
const steps = [];
const replies = app.stdio[4].setEncoding('utf8')[Symbol.asyncIterator]();

function observe(packet) {
  const { method, params } = packet;
  if (method === 'Runtime.exceptionThrown') problems.push('exceção: ' + (params.exceptionDetails?.text ?? '') + ' ' + (params.exceptionDetails?.exception?.description ?? '').slice(0, 160));
  else if (method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(params.type)) problems.push('console.' + params.type);
  else if (method === 'Log.entryAdded' && params.entry.level === 'error') problems.push('log: ' + params.entry.text.slice(0, 160) + ' ' + (params.entry.url ?? ''));
  else if (method === 'Network.responseReceived' && params.response.status >= 400) problems.push(`HTTP ${params.response.status} ${params.response.url}`);
}
async function call(method, params = {}) {
  app.stdio[3].write(JSON.stringify({ id: ++id, method, params, sessionId }) + '\0');
  for (;;) {
    const end = buffer.indexOf('\0');
    if (end < 0) {
      const chunk = await replies.next();
      if (chunk.done) throw new Error('Janela encerrada durante ' + method);
      buffer += chunk.value;
      continue;
    }
    const packet = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (packet.id !== id) { observe(packet); continue; }
    if (packet.error) throw new Error(method + ': ' + packet.error.message);
    return packet.result;
  }
}
async function evaluate(expression) {
  const response = await call('Runtime.evaluate', { expression, returnByValue: true });
  if (response.exceptionDetails) throw new Error('Erro na interface ao avaliar: ' + expression.slice(0, 80));
  return response.result.value;
}
async function until(description, probe, limit = 30000) {
  const stop = Date.now() + limit;
  for (;;) {
    let value;
    try { value = await probe(); } catch (error) { if (/encerrada/.test(error.message)) throw error; }
    if (value) return value;
    if (Date.now() > stop) throw new Error('Tempo esgotado: ' + description);
    await delay(150);
  }
}
async function step(name, action) {
  const before = problems.length;
  await action();
  await delay(400);
  await call('Runtime.evaluate', { expression: '0' }).catch(() => {}); // drena eventos pendentes
  const found = problems.slice(before);
  steps.push({ name, found });
  if (shots && name !== 'Fechar janela') {
    await mkdir(shots, { recursive: true });
    const image = await call('Page.captureScreenshot', { format: 'png' }).catch(() => undefined);
    if (image) await writeFile(join(shots, String(steps.length).padStart(2, '0') + '-' + name.replaceAll(/\W+/g, '-') + '.png'), Buffer.from(image.data, 'base64'));
  }
  console.log((found.length ? 'FALHOU ' : 'ok     ') + name + found.map(item => '\n         ' + item).join(''));
}
const arrive = (path, heading) => until(`${path} (${heading})`, () => evaluate(
  `location.pathname === ${JSON.stringify(path)} && document.readyState !== 'loading' && !!document.querySelector('h1')?.textContent.includes(${JSON.stringify(heading)})`));
const visit = async (path, heading, pathname = path.split('?')[0]) => {
  await evaluate(`location.assign(${JSON.stringify(path)})`);
  await arrive(pathname, heading);
};
const submitForm = (fields, action) => evaluate(`{
  const form = [...document.forms].find(item => item.getAttribute('action') === ${JSON.stringify(action)});
  for (const [name, value] of Object.entries(${JSON.stringify(fields)})) { const field = form.elements.namedItem(name); if (field.type === 'checkbox') field.checked = true; else field.value = value; }
  form.requestSubmit(); true;
}`);

let failure;
try {
  const page = await until('janela do app', async () => (await call('Target.getTargets')).targetInfos
    .find(target => target.type === 'page' && target.url.startsWith('http://127.0.0.1:')), 60000)
    .catch(async () => (await call('Target.getTargets')).targetInfos.find(target => target.type === 'page'));
  ({ sessionId } = await call('Target.attachToTarget', { targetId: page.targetId, flatten: true }));
  for (const domain of ['Runtime', 'Log', 'Network']) await call(domain + '.enable');
  await until('tela de entrada', () => evaluate(`location.hostname === '127.0.0.1' && !!document.querySelector('form[action="/login"]')`), 60000);

  await step('Cadastro', async () => {
    await evaluate(`document.querySelector('a[href="/register"]').click()`);
    await until('formulário de cadastro', () => evaluate('!!document.querySelector("[name=name]")'));
    await submitForm({ name: 'Fumaça', email, password, age: '1' }, '/register');
    await until('workspace após o cadastro', () => evaluate('!!document.querySelector(".composer")'));
  });
  await step('Sair', async () => {
    await evaluate(`document.querySelector('form[action="/logout"]').requestSubmit()`);
    await until('login após sair', () => evaluate(`!!document.querySelector('form[action="/login"]')`));
  });
  await step('Login', async () => {
    await submitForm({ email, password }, '/login');
    await until('workspace após o login', () => evaluate('!!document.querySelector(".composer")'));
  });
  const direct = await evaluate(`[...document.querySelectorAll('a')].map(link => link.getAttribute('href')).find(href => href?.startsWith('/direct?'))`);
  if (!direct) throw new Error('Link de Mensagens diretas não encontrado no workspace.');
  await step('Dashboard', () => visit('/dashboard', 'Dashboard'));
  await step('Mensagens diretas', () => visit(direct.replaceAll('&amp;', '&'), 'Mensagens diretas', '/direct'));
  await step('Feed', () => visit('/posts', 'Feed'));
  await step('Comunidades', () => visit('/communities', 'Comunidades'));
  await step('Skills', () => visit('/skills', 'skills'));
  await step('Configurações', () => visit('/settings', 'Configurações'));
  await step('Fechar janela', async () => {
    await call('Page.close');
    const [code] = await Promise.race([exited, delay(20000).then(() => { throw new Error('O app não encerrou em 20 s.'); })]);
    if (code !== 0) throw new Error('Código de saída ' + code);
  });
} catch (error) {
  failure = error;
} finally {
  if (app.exitCode === null && !app.signalCode) app.kill();
  await exited;
  if (home) await rm(home, { recursive: true, force: true });
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
const failed = failure || steps.some(item => item.found.length);
if (failure) console.log('FALHOU ' + failure.message);
console.log(failed ? 'FALHOU' : 'PASSOU');
process.exit(failed ? 1 : 0);
