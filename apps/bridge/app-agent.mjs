// Bridge do aplicativo de computador. Roda num processo utilitário do Electron (o Node já embutido), iniciado e encerrado pelo
// processo principal. Fala só com o servidor local do próprio app e com o Ollama em loopback. Não tem terminal: o pedido de
// aprovação vai ao processo principal, que o mostra numa janela própria, fora do alcance da página.
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createOllamaAdapter } from './adapters/ollama.mjs';
import { serveRemoteAgent } from './adapters/remote-agent.mjs';
import { assertUnpaired, bridgeDirectory, openCredential, pairingStatus, writeDevice } from './private-device.mjs';

// Ponto de encaixe dos próximos adaptadores (Claude Code, Codex): somar a fábrica aqui e o id em executableAdapters no servidor.
const createAdapter = createOllamaAdapter;
const heartbeatEvery = 30_000;
const inventoryEvery = 15_000;

export function createAppAgent({ send, adapter = createAdapter(), fetcher = fetch, pause = 5000 }) {
  let config; // { origin, key, model, enabled }
  let generation = new AbortController();
  let running = Promise.resolve();
  let revoked = false;
  let stopped = false;
  let approvals = 0;
  const decisions = new Map();

  const report = status => send({ type: 'status', status });
  const call = (path, options = {}) => fetcher(new URL('/api/bridge/v1/' + path, config.origin), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(path === 'pair' ? 10_000 : path === 'heartbeat' ? 3000 : 1000), ...options,
    headers: { 'X-TalkByte-Desktop': config.key, ...options.headers }
  });

  const bearer = token => ({ Authorization: `Bearer ${token}` });
  // A credencial troca sozinha, como no Bridge de terminal. A origem guardada é de outra abertura (porta dinâmica): vale a de agora.
  // Encerrar ou reconfigurar interrompe a troca em andamento: a trava da credencial é solta antes de o processo sair.
  const credential = openCredential((_origin, token, fields) => call('rotate', {
    headers: bearer(token), body: new URLSearchParams(fields), signal: AbortSignal.any([generation.signal, AbortSignal.timeout(10_000)])
  }));

  async function inventory(signal) {
    if (!(await adapter.detect()).available) return { ollama: false, models: [] };
    try { return { ollama: true, models: (await adapter.models(signal)).slice(0, 100) }; }
    catch { return { ollama: true, models: [] }; }
  }

  function ask(job, signal) {
    const id = ++approvals;
    const remaining = job.expiresAt - Date.now();
    if (remaining <= 0 || signal.aborted) return Promise.resolve(false);
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', aborted);
        decisions.delete(id);
      };
      const cancel = () => { finish(); send({ type: 'approval-cancel', id }); };
      const timer = setTimeout(() => { cancel(); resolve(false); }, remaining);
      // Encerrando: não aprova nem recusa; o pedido vence sozinho e nada vai ao modelo.
      const aborted = () => { cancel(); reject(signal.reason); };
      signal.addEventListener('abort', aborted, { once: true });
      decisions.set(id, approved => { finish(); resolve(approved === true); });
      send({ type: 'approval', id, job: { device: job.device, model: config.model, prompt: job.prompt, expiresAt: job.expiresAt } });
    });
  }

  async function serve(model, stop) {
    let beat = 0;
    let checked = Date.now();
    await serveRemoteAgent({
      adapter, model, signal: stop.signal,
      approve: job => ask(job, stop.signal),
      request: async (endpoint, fields) => {
        if (endpoint === 'next') await credential.rotate();
        const headers = bearer((await credential.current()).token);
        if (endpoint === 'next') {
          if (Date.now() - beat >= heartbeatEvery) {
            beat = Date.now();
            await call('heartbeat', { headers }).then(response => response.body?.cancel()).catch(() => {});
          }
          // Modelo removido ou Ollama fechado: para de anunciar e volta a explicar na tela.
          if (Date.now() - checked >= inventoryEvery) {
            checked = Date.now();
            if (!(await inventory(stop.signal)).models.includes(model)) {
              stop.abort();
              return new Response(null, { status: 204 });
            }
          }
        }
        return call('agent/' + endpoint, { headers, body: new URLSearchParams(fields) });
      }
    });
  }

  async function loop(stop) {
    while (!stop.signal.aborted) {
      const found = await inventory(stop.signal).catch(() => ({ ollama: false, models: [] }));
      if (stop.signal.aborted) break;
      const stored = await pairingStatus();
      if (!config.model && found.models.length) config = { ...config, model: found.models[0] };
      const state = stored === 'invalid' ? 'credential-error' : revoked ? 'revoked' : stored === 'missing' ? 'unpaired'
        : !config.enabled ? 'off' : !found.ollama ? 'no-ollama' : !found.models.includes(config.model) ? 'no-model' : 'ready';
      report({ state, paired: stored === 'configured' && !revoked, ...found, model: config.model });
      if (state === 'ready') {
        const inner = new AbortController();
        const forward = () => inner.abort();
        stop.signal.addEventListener('abort', forward, { once: true });
        try {
          await serve(config.model, inner);
        } catch (error) {
          if (/revogado|credencial inválida/i.test(error?.message ?? '')) revoked = true;
          else if (!stop.signal.aborted) report({ state: 'starting', paired: true, ...found, model: config.model });
        } finally {
          stop.signal.removeEventListener('abort', forward);
        }
      }
      await wait(pause, undefined, { signal: stop.signal }).catch(() => {});
    }
  }

  async function restart(change = () => {}) {
    generation.abort();
    await running;
    await change();
    if (stopped || !config) return;
    generation = new AbortController();
    running = loop(generation).catch(() => report({ state: 'credential-error', paired: false, ollama: false, models: [], model: config.model }));
  }

  // Apaga a credencial e as sobras de uma gravação interrompida, que também a contêm.
  async function forget() {
    const names = await readdir(bridgeDirectory).catch(error => { if (error.code !== 'ENOENT') throw error; return []; });
    for (const name of names) {
      if (name === 'device.json' || /^device\.[\da-f]{12}\.tmp$/.test(name)) await rm(join(bridgeDirectory, name), { force: true });
    }
  }

  async function pair(code, name) {
    if (!/^[\w-]{43}$/.test(code)) return 'code';
    // Credencial revogada ou ilegível não serve para nada: a pessoa acabou de confirmar um novo pareamento.
    if (revoked || await pairingStatus() === 'invalid') await forget();
    try { await assertUnpaired(); }
    catch (error) { return /Já existe/.test(error.message) ? 'paired' : 'storage'; }
    let response;
    try { response = await call('pair', { body: new URLSearchParams({ code, name }) }); }
    catch { return 'server'; }
    if (response.status !== 201) return response.status === 429 ? 'limit' : 'code';
    const { token } = await response.json();
    if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) return 'server';
    try { await writeDevice(config.origin, token); }
    catch { return 'storage'; }
    revoked = false;
    return undefined;
  }

  // Uma operação de configuração por vez.
  let queue = Promise.resolve();
  const enqueue = task => (queue = queue.then(task, task).catch(() => {}));

  return {
    receive(message) {
      if (message?.type === 'decision') return void decisions.get(message.id)?.(message.approved);
      if (message?.type === 'configure') {
        const { origin, key, model, enabled } = message;
        return enqueue(() => restart(() => { config = { origin, key, model, enabled }; }));
      }
      if (message?.type === 'pair' || message?.type === 'unlink') {
        return enqueue(async () => {
          let error = 'storage';
          try {
            await restart(async () => {
              if (!config) return;
              if (message.type === 'pair') error = await pair(message.code, message.name);
              else { await forget(); revoked = false; error = undefined; }
            });
          } finally {
            send({ type: 'result', id: message.id, error });
          }
        });
      }
      if (message?.type === 'stop') {
        stopped = true;
        generation.abort();
        return enqueue(() => running);
      }
    }
  };
}

const port = process.parentPort;
if (port) {
  const agent = createAppAgent({ send: message => port.postMessage(message) });
  port.on('message', async ({ data }) => {
    await agent.receive(data);
    if (data?.type === 'stop') process.exit(0);
  });
}
