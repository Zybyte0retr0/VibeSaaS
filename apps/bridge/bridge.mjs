import { createRegistry } from './adapters/registry.mjs';
import { executeRemoteAgent } from './adapters/remote-agent.mjs';
import { createOllamaAdapter } from './adapters/ollama.mjs';
import { createLocalAgentSession } from './adapters/local-session.mjs';
import { folderStore } from './folders.mjs';
import { nativeSessions } from './native-sessions.mjs';
import { assertUnpaired, bridgeDirectory, readDevice, trustedOrigin, writeDevice } from './private-device.mjs';
import { stdin, stderr } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { setTimeout } from 'node:timers/promises';

function request(origin, path, options) {
  return fetch(new URL('/api/bridge/v1/' + path, trustedOrigin(origin)), {
    ...options, redirect: 'error', signal: AbortSignal.timeout(10_000)
  });
}

async function pair(origin, name) {
  origin = trustedOrigin(origin);
  if (!name || name.length > 60) throw new Error('Informe um nome de até 60 caracteres.');
  await assertUnpaired();
  const prompt = createInterface({ input: stdin, output: stderr });
  const code = await prompt.question('Código de pareamento: ').finally(() => prompt.close());
  const response = await request(origin, 'pair', {
    method: 'POST', body: new URLSearchParams({ code: code.trim(), name })
  });
  if (response.status !== 201) throw new Error(`Pareamento recusado (${response.status}).`);
  const { token } = await response.json();
  if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) throw new Error('Credencial inválida.');
  await writeDevice(origin, token);
  console.log('Dispositivo pareado.');
}

async function folders(action, value) {
  const store = folderStore(bridgeDirectory);
  if (action === 'add' && value) {
    const entry = await store.add(value);
    return console.log(`Pasta autorizada: ${entry.id}  ${entry.label}  ${entry.path}`);
  }
  if (action === 'list' && !value) {
    const items = await store.list();
    if (!items.length) return console.log('Nenhuma pasta autorizada.');
    for (const item of items) console.log(`${item.id}  ${item.label}  ${item.path}`);
    return;
  }
  if (action === 'remove' && value) {
    if (!(await store.remove(value))) throw new Error('Pasta não encontrada.');
    return console.log('Pasta removida.');
  }
  throw new Error('Use folders add CAMINHO, folders list ou folders remove ID.');
}

// Native session ids (Claude Code, Codex) live only in this computer's private directory.
async function sessions(action, value) {
  if (action === 'forget-all' && !value) {
    await nativeSessions().forgetAll();
    return console.log('Sessões nativas esquecidas neste computador.');
  }
  throw new Error('Use sessions forget-all.');
}

async function reviewStatus() {
  const { origin, token } = await readDevice();
  const headers = { Authorization: `Bearer ${token}` };
  const pending = await request(origin, 'requests/next', { method: 'POST', headers });
  if (pending.status === 204) {
    console.log('Nenhuma solicitação pendente.');
    return;
  }
  if (pending.status !== 200) throw new Error(`Consulta recusada (${pending.status}).`);
  const { id, operation } = await pending.json();
  if (!/^[a-f0-9-]{36}$/.test(id) || operation !== 'bridge.status') {
    throw new Error('Operação não suportada.');
  }
  const prompt = createInterface({ input: stdin, output: stderr });
  const choice = (await prompt.question('Confirmar atividade deste Bridge? [s/n] ').finally(() => prompt.close())).trim().toLowerCase();
  if (choice !== 's' && choice !== 'n') throw new Error('Informe s ou n para registrar sua decisão.');
  const decision = choice === 's' ? 'approved' : 'denied';
  const response = await request(origin, 'requests/decide', {
    method: 'POST', headers, body: new URLSearchParams({ id, decision })
  });
  if (response.status !== 204) throw new Error(`Solicitação indisponível (${response.status}).`);
  console.log(decision === 'approved' ? 'Atividade confirmada.' : 'Solicitação recusada.');
}

async function reviewLink() {
  if (!stdin.isTTY) throw new Error('Confirme no terminal do computador.');
  const {origin,token} = await readDevice();
  const headers = { Authorization: 'Bearer ' + token };
  const response = await request(origin,'link/next',{method:'POST',headers});
  if (response.status===204) return console.log('Nenhum vínculo pendente.');
  if (!response.ok) throw new Error('Consulta recusada.');
  const {id,label} = await response.json();
  if (!/^[a-f0-9-]{36}$/.test(id) || !/^[\p{L}\p{N} ._-]{1,40}$/u.test(label)) throw new Error('Pedido inválido.');
  const terminal = createInterface({input:stdin,output:stderr});
  const answer = await terminal.question(`Permitir que ${JSON.stringify(label)} (${id.slice(0,8)}) controle este computador? Compare o identificador no celular. [s/N] `)
    .finally(() => terminal.close());
  const decision = answer.trim().toLowerCase()==='s' ? 'allow' : 'deny';
  const result = await request(origin,'link/decide',{method:'POST',headers,body:new URLSearchParams({id,decision})});
  if (result.status!==204) throw new Error('Vínculo indisponível.');
  console.log(decision==='allow' ? 'Vínculo confirmado.' : 'Vínculo recusado.');
}

async function reviewSession() {
  const { origin, token } = await readDevice();
  const headers = { Authorization: `Bearer ${token}` };
  const next = await request(origin, 'sessions/next', { method: 'POST', headers });
  if (next.status === 204) {
    console.log('Nenhuma sessão pendente ou em andamento.');
    return;
  }
  if (next.status !== 200) throw new Error(`Consulta recusada (${next.status}).`);
  const { id, operation, state, sequence } = await next.json();
  if (!/^[a-f0-9-]{36}$/.test(id) || operation !== 'bridge.probe' ||
      !((state === 'pending' && sequence === 1) || (state === 'running' && sequence === 2))) {
    throw new Error('Sessão não suportada.');
  }
  const prompt = createInterface({ input: stdin, output: stderr });
  const choice = (await prompt.question('Executar diagnóstico de conexão do Bridge? [s/n] ')
    .finally(() => prompt.close())).trim().toLowerCase();
  if (choice !== 's' && choice !== 'n') throw new Error('Informe s ou n para tomar uma decisão.');

  async function transition(action, revision) {
    const response = await request(origin, 'sessions/transition', {
      method: 'POST', headers, body: new URLSearchParams({ id, action, sequence: String(revision) })
    });
    if (response.status !== 204) throw new Error(`Sessão indisponível (${response.status}).`);
  }

  if (choice === 'n') {
    if (state === 'pending') await transition('deny', sequence);
    return;
  }
  if (state === 'pending') await transition('approve', sequence);
  await transition('complete', 2);
  console.log('Diagnóstico de conexão confirmado.');
}

async function connect(once) {
  const { origin, token } = await readDevice();
  do {
    let response;
    try {
      response = await request(origin, 'heartbeat', {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }
      });
    } catch {
      if (once) throw new Error('Não foi possível conectar ao TalkByte.');
    }
    if (response?.status === 401) throw new Error('Dispositivo revogado ou credencial inválida.');
    if (once) {
      if (response?.status !== 204) throw new Error('Heartbeat não confirmado.');
      console.log('Heartbeat confirmado.');
      return;
    }
    await setTimeout(30_000);
  } while (true);
}

async function localAgent(model) {
  if (!process.stdin.isTTY) throw new Error('Use um terminal local para aprovar a operação.');
  if (!model) throw new Error('Informe um modelo local já instalado.');
  const adapter = createOllamaAdapter();
  const status = await adapter.detect();
  if (!status.available) throw new Error('Ollama local indisponível.');
  const terminal = createInterface({ input: stdin, output: stderr });
  const input = async () => {
    const prompt = await terminal.question('Solicitação de texto local: ');
    const decision = await terminal.question(`Autorizar agent.text.generate no modelo ${JSON.stringify(model)}? [s/N] `);
    return { prompt, approved: decision.trim().toLowerCase() === 's' };
  };
  const { prompt, approved } = await input().finally(() => terminal.close());
  if (!approved) return;
  const session = createLocalAgentSession(adapter, { model, prompt, approved, expiresAt: Date.now() + 60_000 });
  process.once('SIGINT', session.cancel);
  try {
    for await (const event of session.run()) {
      if (event.type === 'text') process.stdout.write(event.text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ''));
    }
    process.stdout.write('\n');
  } finally {
    process.removeListener('SIGINT', session.cancel);
  }
}

// Local folders that still validate, as the id/label pairs the server may know. Never paths.
async function advertisedFolders(store) {
  const found = [];
  for (const { id, label } of await store.list()) if (await store.get(id)) found.push({ id, label });
  return found;
}

async function remoteAgent(model, provider) {
  if (!stdin.isTTY) throw new Error('Use um terminal interativo para habilitar o Bridge remoto.');
  const store = folderStore(bridgeDirectory);
  // Folder mode (and its approval relay) is declared only for Claude Code and Codex with a folder at start.
  const useFolders = provider === 'claude-code' || provider === 'codex' ? (await store.list()).length > 0 : false;
  const registry = createRegistry();
  const connection = provider ? await registry.gateway(provider, model, { folders: useFolders, native: provider === 'claude-code' || provider === 'codex' }) : await registry.connect('ollama', model);
  const adapter = connection.execution;
  if (!adapter && !provider) throw new Error('Execução não autorizada.');
  const { origin, token } = await readDevice();
  const terminal = createInterface({ input: stdin, output: stderr });
  const submit = (endpoint, fields) => fetch(new URL('/api/bridge/v1/agent/' + endpoint, trustedOrigin(origin)), {
    method: 'POST', headers: { Authorization: `Bearer ${token}` },
    body: new URLSearchParams(fields), redirect: 'error', signal: AbortSignal.timeout(1000)
  });
  let timer, folderTimer, instance, failed = false;
  try {
    if (provider) {
      const data = connection.announcement;
      const advertise = async () => {
        const response = await submit('announce', { ...data, instance: model.replace(/[^\w.-]/g, '_').slice(0,40), capabilities:data.capabilities.join(',') });
        if (response.status !== 200) throw new Error('Conexão recusada.');
        const { connection: id } = await response.json();
        if (!/^[a-f0-9-]{36}$/.test(id) || (instance && instance !== id)) throw new Error('Instância inválida.');
        instance = id;
      };
      await advertise();
      if (!adapter) throw new Error('Login local ou capacidade de texto indisponível.');
      timer = globalThis.setInterval(() => advertise().catch(() => { failed = true; }), 3000);
      if (useFolders) {
        // Sent at start, then every 5 s when changed or every 30 s. A network failure only delays the next try.
        let sent = '', sentAt = 0, busy = false;
        const sync = async () => {
          if (busy) return;
          busy = true;
          try {
            const body = JSON.stringify(await advertisedFolders(store));
            if (body === sent && Date.now() - sentAt < 30_000) return;
            if ((await submit('folders', { folders: body })).status === 204) { sent = body; sentAt = Date.now(); }
          } catch { /* retry on the next tick */ } finally { busy = false; }
        };
        await sync();
        folderTimer = globalThis.setInterval(sync, 5000);
      }
    }
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (failed) throw new Error('Conexão interrompida.');
      await connection.reportLimit(submit, instance);
      const result = await executeRemoteAgent({
        request: (path, data) => {
          if (failed) throw new Error('Conexão interrompida.');
          return submit(path, data);
        }, adapter, model, connection: instance, folders: useFolders ? store : undefined, sessions: provider ? nativeSessions() : undefined,
        approve: async job => {
          const remaining = job.expiresAt - Date.now();
          if (remaining <= 0) return false;
          const folder = job.folder ? await store.get(job.folder) : undefined;
          if (job.folder && !folder) return false;
          const label = JSON.stringify({ sessão: job.id, dispositivo: job.device, modelo: model, expira: new Date(job.expiresAt).toISOString() });
          const reply = await terminal.question(`TalkByte · ${provider ?? 'Ollama'} · agent.text.generate · ${label}\n` +
            `Texto enviado ao modelo: ${JSON.stringify(job.prompt)}\n` +
            (folder
              ? `Pasta autorizada: ${JSON.stringify(folder.label)} (${folder.path}). A IA só toca nesta pasta e cada leitura ou alteração será decidida por você no TalkByte. Autorizar? [s/N] `
              : provider && provider !== 'ollama'
              ? 'O texto será enviado ao provedor externo com a sua conta. Autorizar e compartilhar resposta? [s/N] '
              : 'Até 256 tokens, contexto 2048 e 60 segundos, somente texto. Compartilhar resposta com o solicitante? [s/N] '),
            { signal: AbortSignal.timeout(remaining) }).catch(() => '');
          if (reply.trim().toLowerCase() !== 's') return false;
          return !adapter.authStatus || (await adapter.authStatus()) === 'ok';
        }
      });
      if (result !== 'idle') {
        console.log(`Sessão encerrada: ${result}.`);
        return;
      }
      await setTimeout(500);
    }
  } finally {
    clearInterval(timer);
    clearInterval(folderTimer);
    terminal.close();
  }
}

try {
  const [, , command, origin, name] = process.argv;
  if (command === 'pair') await pair(origin, name);
  else if (command === 'folders') await folders(origin, name);
  else if (command === 'sessions') await sessions(origin, name);
  else if (command === 'connect') await connect(origin === '--once');
  else if (command === 'review-link') await reviewLink();
  else if (command === 'review-status') await reviewStatus();
  else if (command === 'review-session') await reviewSession();
  else if (command === 'agent-detect') console.log(JSON.stringify(await createOllamaAdapter().detect()));
  else if (command === 'agent-local') await localAgent(origin);
  else if (command === 'gateway' && origin && name) {
    await remoteAgent(name, origin).catch(() => { throw new Error('Gateway indisponível. Confira login local, versão e pareamento.'); });
  }
  else if (command === 'agent-remote') await remoteAgent(origin);
  else throw new Error('Use pair, connect, review-status, review-session, agent-detect, agent-local, agent-remote, folders ou sessions.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
