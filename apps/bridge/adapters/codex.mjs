import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { terminate } from './claude-code.mjs';
import { createCodexHandshake } from './codex-contract.mjs';

// Adaptador de texto do Codex. Fala com o Codex App Server (JSON-RPC por stdio, `codex app-server --listen stdio://`) da CLI já
// logada na conta do próprio usuário. Escolha registrada: o App Server é o contrato documentado e verificado neste repositório
// (inicialização em scripts/verify-codex-stdio.mjs); só ele entrega deltas de texto, pedidos de aprovação que o Bridge pode negar e
// `turn/interrupt`. `codex exec --json` só entrega a mensagem pronta e não traz pedidos de aprovação para negar.
// Sem ferramentas: sandbox somente leitura, política de aprovação "untrusted" (pergunta antes de quase tudo; o Bridge nega), pasta temporária vazia, e qualquer pedido de aprovação
// ou item que não seja texto é NEGADO e encerra a sessão (falha fechada). Nunca usa chave de API do TalkByte nem lê credenciais.
const probe = promisify(execFile);
const clientVersion = '0.1.0';

export const codexCapabilities = Object.freeze({
  detect: true, textStreaming: true, cancelTransport: true, cancelProcess: true,
  tools: false, projectAccess: false, remoteProjects: false
});

export const codexLimits = Object.freeze({
  promptBytes: 4096, timeoutMs: 60_000, outputBytes: 1024 * 1024, lineBytes: 128 * 1024, frames: 4096, killGraceMs: 3000
});

// `default` não envia modelo e usa o da conta. Modelos extras: TALKBYTE_CODEX_MODELS="gpt-a,gpt-b" (nomes simples, até 8).
export function codexModels(source = process.env) {
  const extra = typeof source.TALKBYTE_CODEX_MODELS === 'string' ? source.TALKBYTE_CODEX_MODELS.split(',') : [];
  const valid = extra.map(item => item.trim()).filter(item => /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(item) && item !== 'default');
  return Object.freeze(['default', ...new Set(valid)].slice(0, 9));
}

// Nada do TalkByte (TALKBYTE_*), nem OPENAI_*/CODEX_* além de CODEX_HOME, nem tokens: só o necessário para achar a CLI e o login
// que a própria conta já tem em CODEX_HOME. Proxy e certificados da rede do usuário ficam.
const allowedEnvironment = [
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'WINDIR', 'ComSpec', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
  'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'CODEX_HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY',
  'https_proxy', 'http_proxy', 'no_proxy', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS'
];

export function minimalCodexEnvironment(source = process.env) {
  const env = { NO_COLOR: '1', CI: '1' };
  for (const key of allowedEnvironment) {
    if (typeof source[key] === 'string' && source[key] && !source[key].includes('\0')) env[key] = source[key];
  }
  return env;
}

// Sem shell, um atalho .cmd/.bat do npm não roda no Windows. O caminho opcional precisa ser absoluto e de um executável nativo.
export function resolveCodexCommand(source = process.env) {
  const override = source.TALKBYTE_CODEX_BIN;
  if (override === undefined || override === '') return 'codex';
  if (!isAbsolute(override) || override.includes('\0') || /\.(?:cmd|bat|ps1)$/i.test(override)) {
    throw new Error('TALKBYTE_CODEX_BIN deve ser o caminho absoluto de um executável (não .cmd, .bat ou .ps1).');
  }
  return override;
}

export function codexVersion(stdout) {
  if (typeof stdout !== 'string') return null;
  const version = /^(?:codex-cli\s+)?v?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)$/.exec(stdout.trim())?.[1];
  return version && version.length <= 50 ? version : null;
}

const failure = (code, message) => Object.assign(new Error(message), { code });
const messages = {
  auth: 'O Codex não está logado. Execute codex e entre com a sua conta.',
  rate_limit: 'A conta do Codex atingiu um limite de uso.',
  provider: 'O Codex recusou ou falhou na execução.'
};
// Só escolhe entre mensagens fixas; o texto do provedor nunca é repetido.
function classify(error) {
  let text = '';
  try { text = JSON.stringify(error ?? '').toLowerCase(); } catch { /* fica provider */ }
  if (/unauthori[sz]ed|authentication|not logged|login|sign.?in/.test(text)) return 'auth';
  if (/usage.?limit|rate.?limit|quota|too.?many/.test(text)) return 'rate_limit';
  return 'provider';
}
// Itens do turno que são só texto. Qualquer outro (comando, patch, MCP, busca na web...) é ferramenta e falha fechada.
const textItems = new Set(['agentMessage', 'reasoning', 'userMessage']);
const approvalMethods = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval']);
const ids = /^[\w.:-]{1,128}$/;

export function createCodexAdapter({
  command = resolveCodexCommand(), environment = process.env, workRoot = tmpdir(), limits = {}
} = {}) {
  const { promptBytes, timeoutMs, outputBytes, lineBytes, frames, killGraceMs } = { ...codexLimits, ...limits };
  const env = () => minimalCodexEnvironment(environment);
  const models = codexModels(environment);

  async function version(signal) {
    try {
      const { stdout } = await probe(command, ['--version'], {
        timeout: 1500, maxBuffer: 4096, windowsHide: true, encoding: 'utf8', env: env(), signal, shell: false
      });
      return codexVersion(stdout);
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  }

  return {
    id: 'codex',
    capabilities: codexCapabilities,
    describe: {
      label: 'Codex (CLI na sua conta)',
      limits: `Sandbox somente leitura, sem comandos, sem arquivos e sem ferramentas (qualquer pedido é negado), até ${timeoutMs / 1000} segundos, somente texto.`
    },
    async detect() {
      const found = await version();
      return found ? { available: true, version: found, capabilities: codexCapabilities }
        : { available: false, capabilities: codexCapabilities };
    },
    async models(signal) {
      return await version(signal) ? [...models] : [];
    },

    async *streamText({ model, prompt, signal, beforeSend }) {
      if (typeof model !== 'string' || !models.includes(model) || typeof prompt !== 'string' || !prompt.trim() ||
          Buffer.byteLength(prompt) > promptBytes) {
        throw new Error('Modelo ou solicitação inválida.');
      }
      const lifetime = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
      if (!(await version(lifetime))) throw failure('unavailable', 'O Codex não respondeu à checagem de versão.');
      lifetime.throwIfAborted();
      if (beforeSend) await beforeSend();
      lifetime.throwIfAborted();
      const directory = await mkdtemp(join(workRoot, 'talkbyte-codex-'));
      try {
        yield* run(directory, model, prompt, lifetime);
      } finally {
        await rm(directory, { recursive: true, force: true }).catch(() => {});
      }
    }
  };

  async function* run(cwd, model, prompt, lifetime) {
    const child = spawn(command, ['app-server', '--listen', 'stdio://'], {
      cwd, env: env(), shell: false, windowsHide: true, detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'ignore']
    });
    const closed = new Promise(resolve => {
      child.once('close', (code, signalName) => resolve({ code, signal: signalName }));
      child.once('error', error => resolve({ error }));
    });
    const waitExit = async () => {
      let timer;
      const result = await Promise.race([closed, new Promise(resolve => { timer = setTimeout(resolve, killGraceMs, undefined); })]);
      clearTimeout(timer);
      return result;
    };
    const onAbort = () => terminate(child);
    lifetime.addEventListener('abort', onAbort, { once: true });
    if (lifetime.aborted) onAbort();
    child.stdin.on('error', () => {});
    const send = message => new Promise(resolve => child.stdin.write(JSON.stringify(message) + '\n', () => resolve()));

    let completedNormally = false;
    let problem;
    try {
      const handshake = createCodexHandshake({ id: 1, clientVersion });
      let phase = 'initialize';
      let threadId = '';
      let sequence = 0;
      let total = 0;
      let bytes = 0;
      let count = 0;
      let pending = '';
      let buffered = '';
      let streamed = false;
      let flushedAt = Date.now();
      const streamedItems = new Set();
      const decode = new TextDecoder('utf-8', { fatal: true });
      const text = chunk => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > 64 * 1024) throw failure('limit', 'A resposta excedeu o limite.');
        streamed = true;
        buffered += chunk;
        if (Buffer.byteLength(buffered) >= 256 || Date.now() - flushedAt >= 150) return flush();
      };
      const flush = () => {
        if (!buffered) return;
        const event = { sequence: ++sequence, type: 'text', text: buffered };
        buffered = '';
        flushedAt = Date.now();
        return event;
      };
      const refuse = async value => {
        // Nega o pedido (aprovação de comando ou patch, entrada do usuário, chamada de ferramenta) e falha fechada.
        const reply = approvalMethods.has(value.method)
          ? { id: value.id, result: { decision: 'decline' } }
          : { id: value.id, error: { code: -32601, message: 'Negado pelo TalkByte.' } };
        await send(reply);
        await new Promise(resolve => setTimeout(resolve, 100));
        throw failure('tools', 'O Codex pediu comando, arquivo ou ferramenta. O pedido foi negado e a execução, encerrada.');
      };
      const bad = () => failure('protocol', 'Saída do Codex inválida.');

      const handle = async function* (line) {
        if (++count > frames) throw failure('limit', 'A saída do Codex excedeu o limite.');
        if (phase === 'initialize') {
          const result = handshake.receive(line);
          if (result.status === 'provider-refused') throw failure('provider', messages.provider);
          if (result.status !== 'contract-only') throw bad();
          await send(result.notification);
          phase = 'thread';
          await send({ id: 2, method: 'thread/start', params: {
            ...(model === 'default' ? {} : { model }), cwd, approvalPolicy: 'untrusted', sandbox: 'read-only', ephemeral: true
          } });
          return;
        }
        let value;
        try { value = JSON.parse(line); } catch { throw bad(); }
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad();
        const params = value.params && typeof value.params === 'object' ? value.params : {};
        if (typeof value.method === 'string') {
          if (value.id !== undefined) return await refuse(value);
          if (typeof params.threadId === 'string' && threadId && params.threadId !== threadId) throw bad();
          if (value.method === 'item/agentMessage/delta') {
            if ((phase !== 'streaming' && phase !== 'turn') || typeof params.delta !== 'string') throw bad();
            if (typeof params.itemId === 'string') streamedItems.add(params.itemId);
            const event = text(params.delta);
            if (event) yield event;
          } else if (value.method === 'item/started' || value.method === 'item/completed') {
            const item = params.item;
            if (!item || typeof item !== 'object' || typeof item.type !== 'string') throw bad();
            if (!textItems.has(item.type)) throw failure('tools', 'O Codex iniciou uma ferramenta. Execução recusada.');
            if (value.method === 'item/completed' && item.type === 'agentMessage' && typeof item.text === 'string' && item.text &&
                !(typeof item.id === 'string' && streamedItems.has(item.id)) && !streamed) {
              const event = text(item.text);
              if (event) yield event;
            }
          } else if (value.method === 'error') {
            if (params.willRetry !== true) throw failure(classify(params), messages[classify(params)]);
          } else if (value.method === 'turn/completed') {
            if (phase !== 'streaming' && phase !== 'turn') throw bad();
            const status = params.turn?.status;
            if (status === 'failed') throw failure(classify(params.turn?.error), messages[classify(params.turn?.error)]);
            if (status !== 'completed') throw failure('provider', messages.provider);
            const last = flush();
            if (last) yield last;
            yield { sequence: ++sequence, type: 'completed', tokenCount: null };
            completedNormally = true;
          }
          return;
        }
        // Respostas às nossas chamadas.
        if ('error' in value) throw failure(classify(value.error), messages[classify(value.error)]);
        const result = value.result && typeof value.result === 'object' ? value.result : undefined;
        if (phase === 'thread' && value.id === 2) {
          const id = result?.thread?.id;
          if (typeof id !== 'string' || !ids.test(id)) throw bad();
          threadId = id;
          phase = 'turn';
          await send({ id: 3, method: 'turn/start', params: {
            threadId, input: [{ type: 'text', text: prompt }], cwd, approvalPolicy: 'untrusted', sandboxPolicy: { type: 'readOnly' },
            ...(model === 'default' ? {} : { model })
          } });
        } else if (phase === 'turn' && value.id === 3) {
          if (typeof result?.turn?.id !== 'string' || !ids.test(result.turn.id)) throw bad();
          phase = 'streaming';
        } else throw bad();
      };

      await send(handshake.request);
      for await (const chunk of child.stdout) {
        lifetime.throwIfAborted();
        total += chunk.length;
        if (total > outputBytes) throw failure('limit', 'A saída do Codex excedeu o limite.');
        pending += decode.decode(chunk, { stream: true });
        let newline;
        while ((newline = pending.indexOf('\n')) !== -1) {
          const line = pending.slice(0, newline).trim();
          pending = pending.slice(newline + 1);
          if (Buffer.byteLength(line) > lineBytes) throw failure('limit', 'Linha de saída grande demais.');
          if (line) yield* handle(line);
          if (completedNormally) return;
        }
        if (Buffer.byteLength(pending) > lineBytes) throw failure('limit', 'Linha de saída grande demais.');
      }
      pending += decode.decode();
      if (pending.trim()) yield* handle(pending.trim());
      if (completedNormally) return;
      lifetime.throwIfAborted();
      throw failure('protocol', 'O Codex terminou sem confirmação.');
    } catch (error) {
      problem = error;
    } finally {
      lifetime.removeEventListener('abort', onAbort);
      // Nada de processo órfão: o App Server é de longa duração, então o grupo sempre é encerrado.
      terminate(child);
      const exit = await waitExit();
      if (problem && !exit && problem.name === 'AbortError') {
        problem = failure('unconfirmed', 'O processo do Codex não confirmou o encerramento.');
      }
      if (problem && exit?.error && !problem.code) problem = failure('unavailable', 'Não foi possível iniciar o Codex.');
    }
    if (problem) throw problem;
  }
}
