// Linux only. Run in an isolated network namespace (docs/TESTES_DESKTOP.md).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

// Only inherited pipes. No debugging port, real profile or external connection.
async function run(executable, home, reopen) {
  const app = spawn(executable, ['--ozone-platform=headless', '--remote-debugging-pipe'], {
    cwd: home, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    env: { HOME: home, XDG_CONFIG_HOME: join(home, 'config'), PATH: process.env.PATH, LANG: 'C.UTF-8' }
  });
  const exit = once(app, 'exit');
  let id = 0;
  let sessionId;
  let buffer = '';
  const replies = app.stdio[4].setEncoding('utf8')[Symbol.asyncIterator]();

  // One command at a time. Consume events and fragments until the matching reply.
  async function call(method, params = {}) {
    app.stdio[3].write(JSON.stringify({ id: ++id, method, params, sessionId }) + '\0');
    for (;;) {
      const end = buffer.indexOf('\0');
      if (end < 0) {
        const chunk = await replies.next();
        assert(!chunk.done, 'Janela encerrada durante ' + method);
        buffer += chunk.value;
        continue;
      }
      const packet = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (packet.id !== id) continue;
      assert(!packet.error, method);
      return packet.result;
    }
  }
  async function evaluate(expression) {
    const response = await call('Runtime.evaluate', { expression, returnByValue: true });
    assert(!response.exceptionDetails, 'Erro na interface');
    return response.result.value;
  }
  async function until(probe) {
    for (;;) {
      const result = await probe();
      if (result) return result;
      await delay(100);
    }
  }
  async function session() {
    const page = await until(async () => (await call('Target.getTargets')).targetInfos
      .find(target => target.type === 'page' && target.url.startsWith('data:text/html')));
    ({ sessionId } = await call('Target.attachToTarget', { targetId: page.targetId, flatten: true }));
    // Hold the first stylesheet so Register replaces the login page before load.
    if (!reopen) await call('Fetch.enable', { patterns: [{ urlPattern: '*/style.css' }] });
    await until(() => evaluate(`!!document.querySelector('form[action="/login"]')`));
    assert.equal(await evaluate('location.hostname'), '127.0.0.1');
    assert.notEqual(await evaluate('location.port'), '3000');
    if (!reopen) {
      assert.notEqual(await evaluate('document.readyState'), 'complete');
      await evaluate(`document.querySelector('a[href="/register"]').click()`);
      await until(() => evaluate('!!document.querySelector("[name=name]")'));
      await call('Fetch.disable');
    }
    await evaluate(`{
      const form = document.querySelector('form');
      if (form.elements.namedItem('name')) form.elements.namedItem('name').value = 'Teste';
      form.elements.email.value = 'offline@example.test';
      form.elements.password.value = 'synthetic-offline-only';
      form.requestSubmit();
    }`);
    await until(() => evaluate('!!document.querySelector(".composer")'));
    if (!reopen) {
      await evaluate('document.querySelector("textarea").value="offline-check"; document.querySelector(".composer").requestSubmit()');
    }
    await until(() => evaluate(`document.querySelector('.connected')?.hidden === false &&
      document.querySelector('.message p')?.textContent === 'offline-check'`));
    assert.equal(await evaluate('document.querySelectorAll(".message p").length'), 1);
    await call('Page.close');
    const [code] = await exit;
    assert.equal(code, 0);
  }
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(reopen ? 'Tempo de reabertura' : 'Tempo de abertura')), 75000);
    });
    await Promise.race([session(), timeout]);
  } finally {
    clearTimeout(timer);
    if (app.exitCode === null && !app.signalCode) app.kill();
    await exit;
  }
}

test('Electron Linux sem internet recupera o histórico após reinício com a porta 3000 ocupada', async t => {
  assert.equal(process.platform, 'linux');
  assert(process.argv[2], 'Informe o executável extraído do pacote');
  assert(Object.values(networkInterfaces()).flat().every(address => address.internal),
    'Execute em um namespace sem rede externa');
  const busy = createServer(socket => socket.destroy());
  busy.listen(3000, '127.0.0.1');
  await once(busy, 'listening');
  t.after(() => busy.close());
  const home = await mkdtemp(join(tmpdir(), 'tb-offline-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const exe = resolve(process.argv[2]);
  await run(exe, home, false);
  await run(exe, home, true);
});
