import { createRegistry } from './adapters/registry.mjs';
import { describeJob, serveRemoteAgent } from './adapters/remote-agent.mjs';
import { createOllamaAdapter } from './adapters/ollama.mjs';
import { createLocalAgentSession } from './adapters/local-session.mjs';
import { assertUnpaired, openCredential, readDevice, trustedOrigin, writeDevice } from './private-device.mjs';
import { stdin, stderr } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { setTimeout } from 'node:timers/promises';

function request(origin, path, options) {
  return fetch(new URL('/api/bridge/v1/' + path, trustedOrigin(origin)), {
    ...options, redirect: 'error', signal: AbortSignal.timeout(10_000)
  });
}

// Credencial compartilhada com os outros processos deste computador; troca sozinha quando o servidor pede.
const credential = openCredential((origin, token, fields) => request(origin, 'rotate', {
  method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: new URLSearchParams(fields)
}));
async function device() {
  await credential.rotate();
  return credential.current();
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

async function reviewStatus() {
  const { origin, token } = await device();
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

async function reviewSession() {
  const { origin, token } = await device();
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
  // Sem pareamento ou com o arquivo inválido, falha já; o laço abaixo tolera falta de rede.
  await readDevice();
  do {
    let response;
    try {
      const { origin, token } = await device();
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

async function remoteAgent(model, provider = 'ollama') {
  if (!stdin.isTTY) throw new Error('Use um terminal interativo para habilitar o Bridge remoto.');
  const connection = await createRegistry().connect(provider, model);
  const adapter = connection.execution;
  if (!adapter) throw new Error('Execução não autorizada.');
  await readDevice();
  const terminal = createInterface({ input: stdin, output: stderr });
  const submit = async (endpoint, fields) => {
    // A pergunta de rotação só entre pedidos; a credencial é relida a cada envio se outro processo a trocou.
    if (endpoint === 'next') await credential.rotate();
    const { origin, token } = await credential.current();
    return fetch(new URL('/api/bridge/v1/agent/' + endpoint, trustedOrigin(origin)), {
      method: 'POST', headers: { Authorization: `Bearer ${token}` },
      body: new URLSearchParams(fields), redirect: 'error', signal: AbortSignal.timeout(1000)
    });
  };
  const stopping = new AbortController();
  const stop = () => stopping.abort();
  // Com o readline aberto o Ctrl+C chega por ele; fora dele, pelo processo.
  terminal.on('SIGINT', stop);
  // Entrada encerrada (Ctrl+D): parar, em vez de recusar sozinho os próximos pedidos.
  terminal.once('close', stop);
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  console.log(`Bridge ligado ao modelo ${JSON.stringify(model)}. Cada mensagem pede aprovação neste terminal. Ctrl+C encerra.`);
  try {
    await serveRemoteAgent({
      request: submit, adapter, model, signal: stopping.signal, reportLimit: connection.reportLimit, log: message => console.log(message),
      report: (code, message) => console.error(`Falha (${code}): ${message}`),
      approve: async job => {
        const remaining = job.expiresAt - Date.now();
        if (remaining <= 0) return false;
        // Nada digitado antes do pedido aparecer vale como resposta.
        terminal.write(null, { ctrl: true, name: 'u' });
        const reply = await terminal.question(describeJob(job, model, adapter.describe),
          { signal: AbortSignal.any([AbortSignal.timeout(remaining), stopping.signal]) }).catch(() => '');
        // Encerrando: não aprova nem recusa; o pedido vence sozinho e nada vai ao modelo.
        stopping.signal.throwIfAborted();
        return reply.trim().toLowerCase() === 's';
      }
    });
    console.log('Bridge encerrado.');
  } finally {
    terminal.close();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

try {
  const [, , command, origin, name] = process.argv;
  if (command === 'pair') await pair(origin, name);
  else if (command === 'connect') await connect(origin === '--once');
  else if (command === 'review-status') await reviewStatus();
  else if (command === 'review-session') await reviewSession();
  else if (command === 'agent-detect') console.log(JSON.stringify(await createOllamaAdapter().detect()));
  else if (command === 'agent-local') await localAgent(origin);
  else if (command === 'agent-remote') await remoteAgent(origin);
  else if (command === 'agent-remote-codex') await remoteAgent(origin || 'default', 'codex');
  else if (command === 'agent-remote-claude') await remoteAgent(origin || 'default', 'claude-code');
  else throw new Error('Use pair, connect, review-status, review-session, agent-detect, agent-local, agent-remote, agent-remote-claude ou agent-remote-codex.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
