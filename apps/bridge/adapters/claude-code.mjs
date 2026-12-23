import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { createClaudeOutputContract } from './claude-contract.mjs';

// Adaptador de texto do Claude Code. Executa a CLI `claude` já logada na conta do próprio usuário, em modo não
// interativo, sem ferramentas, sem MCP, em um diretório temporário vazio, com ambiente mínimo e sem shell.
// Nunca usa chave de API do TalkByte e nunca lê credenciais: a própria CLI usa o login que o usuário já fez.
const probe = promisify(execFile);

export const claudeCodeCapabilities = Object.freeze({
  detect: true, textStreaming: true, cancelTransport: true, cancelProcess: true,
  tools: false, projectAccess: false, remoteProjects: false
});

// Apelidos documentados da CLI (--model). "default" não envia --model e usa o modelo padrão da conta.
export const claudeCodeModels = Object.freeze(['default', 'sonnet', 'opus', 'haiku']);

export const claudeCodeLimits = Object.freeze({
  promptBytes: 4096, timeoutMs: 60_000, outputBytes: 1024 * 1024, lineBytes: 128 * 1024, frames: 4096, killGraceMs: 3000
});

// Ferramentas nativas conhecidas, negadas além de `--tools ""` (defesa em profundidade; o init é conferido de novo).
const deniedTools = 'Bash,BashOutput,KillShell,Edit,MultiEdit,Write,NotebookEdit,Read,Glob,Grep,LS,WebFetch,WebSearch,Task,TodoWrite,SlashCommand,ExitPlanMode';

// Nada do TalkByte (TALKBYTE_*), nem chaves de API (ANTHROPIC_*), nem tokens: só o necessário para localizar a CLI
// e o login da própria conta. Proxy e certificados da rede do usuário ficam, pois sem eles a CLI não alcança a conta.
const allowedEnvironment = [
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'WINDIR', 'ComSpec', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
  'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'CLAUDE_CONFIG_DIR', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY',
  'https_proxy', 'http_proxy', 'no_proxy', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS'
];

export function minimalEnvironment(source = process.env) {
  const env = { NO_COLOR: '1', CI: '1' };
  for (const key of allowedEnvironment) {
    if (typeof source[key] === 'string' && source[key] && !source[key].includes('\0')) env[key] = source[key];
  }
  return env;
}

// Sem shell, um atalho .cmd/.bat do npm não roda no Windows. O caminho opcional precisa ser absoluto e de um executável.
export function resolveClaudeCommand(source = process.env) {
  const override = source.TALKBYTE_CLAUDE_BIN;
  if (override === undefined || override === '') return 'claude';
  if (!isAbsolute(override) || override.includes('\0') || /\.(?:cmd|bat|ps1)$/i.test(override)) {
    throw new Error('TALKBYTE_CLAUDE_BIN deve ser o caminho absoluto de um executável (não .cmd, .bat ou .ps1).');
  }
  return override;
}

export function claudeVersion(stdout) {
  if (typeof stdout !== 'string') return null;
  const version = /^v?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)(?:\s+\(Claude Code\))?$/.exec(stdout.trim())?.[1];
  return version && version.length <= 50 ? version : null;
}

function selectable(model) {
  return typeof model === 'string' && claudeCodeModels.includes(model);
}

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function terminate(child) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, shell: false })
        .once('error', () => {}).unref();
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch { /* o grupo pode já ter terminado */ }
  try { child.kill('SIGKILL'); } catch { /* idem */ }
}

export function createClaudeCodeAdapter({
  command = resolveClaudeCommand(), environment = process.env, workRoot = tmpdir(), limits = {}
} = {}) {
  const { promptBytes, timeoutMs, outputBytes, lineBytes, frames, killGraceMs } = { ...claudeCodeLimits, ...limits };
  const env = () => minimalEnvironment(environment);

  async function version(signal) {
    try {
      const { stdout } = await probe(command, ['--version'], {
        timeout: 1500, maxBuffer: 4096, windowsHide: true, encoding: 'utf8', env: env(), signal, shell: false
      });
      return claudeVersion(stdout);
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  }

  return {
    id: 'claude-code',
    capabilities: claudeCodeCapabilities,
    // Texto mostrado no terminal local na hora de aprovar (remote-agent.mjs).
    describe: {
      label: 'Claude Code (CLI na sua conta)',
      limits: `Sem ferramentas, sem arquivos e sem rede além da própria CLI, até ${timeoutMs / 1000} segundos, somente texto.`
    },
    async detect() {
      const found = await version();
      return found ? { available: true, version: found, capabilities: claudeCodeCapabilities }
        : { available: false, capabilities: claudeCodeCapabilities };
    },
    async models(signal) {
      return await version(signal) ? [...claudeCodeModels] : [];
    },

    async *streamText({ model, prompt, signal, beforeSend }) {
      if (!selectable(model) || typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt) > promptBytes) {
        throw new Error('Modelo ou solicitação inválida.');
      }
      const lifetime = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
      if (!(await version(lifetime))) throw failure('unavailable', 'O Claude Code não respondeu à checagem de versão.');
      lifetime.throwIfAborted();
      if (beforeSend) await beforeSend();
      lifetime.throwIfAborted();
      const directory = await mkdtemp(join(workRoot, 'talkbyte-claude-'));
      try {
        yield* run(directory, model, prompt, lifetime);
      } finally {
        await rm(directory, { recursive: true, force: true }).catch(() => {});
      }
    }
  };

  async function* run(cwd, model, prompt, lifetime) {
    const args = [
      '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--tools', '', '--disallowedTools', deniedTools, '--strict-mcp-config', '--disable-slash-commands',
      '--no-session-persistence', '--max-turns', '1',
      ...(model === 'default' ? [] : ['--model', model])
    ];
    const child = spawn(command, args, {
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
    child.stdin.end(prompt);

    let completedNormally = false;
    let problem;
    try {
      const contract = { value: undefined };
      let sequence = 0;
      let pending = '';
      let total = 0;
      let buffered = '';
      let streamed = false;
      let flushedAt = Date.now();
      let providerCode = 'provider';
      const text = chunk => {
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
      const decode = new TextDecoder('utf-8', { fatal: true });
      const frame = line => {
        let value;
        try { value = JSON.parse(line); } catch { throw failure('protocol', 'Saída do Claude Code inválida.'); }
        if (!value || typeof value !== 'object') throw failure('protocol', 'Saída do Claude Code inválida.');
        if (!contract.value) {
          if (typeof value.session_id !== 'string' || !/^[\w-]{1,128}$/.test(value.session_id)) {
            throw failure('protocol', 'Saída do Claude Code sem sessão.');
          }
          contract.value = createClaudeOutputContract(value.session_id, { maxFrames: frames });
        }
        if (value.type === 'system' && value.subtype === 'init') {
          const quiet = (!value.tools || (Array.isArray(value.tools) && !value.tools.length)) &&
            (!value.mcp_servers || (Array.isArray(value.mcp_servers) && !value.mcp_servers.length));
          if (!quiet) throw failure('tools', 'O Claude Code anunciou ferramentas. Execução recusada.');
        }
        if (value.type === 'assistant') {
          const blocks = Array.isArray(value.message?.content) ? value.message.content : [];
          if (blocks.some(block => block?.type !== 'text')) throw failure('tools', 'O Claude Code pediu uma ferramenta. Execução recusada.');
          if (value.error === 'authentication_failed') providerCode = 'auth';
          else if (value.error === 'rate_limit') providerCode = 'rate_limit';
        }
        const decoded = contract.value.accept(value);
        if (decoded.status === 'text') return { kind: 'text', text: decoded.text };
        if (decoded.status === 'completed') {
          if (!streamed && typeof value.result === 'string' && value.result) {
            if (Buffer.byteLength(value.result) > 64 * 1024) throw failure('limit', 'A resposta excedeu o limite.');
            return { kind: 'completed', fallback: value.result };
          }
          return { kind: 'completed' };
        }
        if (decoded.status === 'provider-error') {
          const messages = { auth: 'O Claude Code não está logado. Execute claude e use /login.',
            rate_limit: 'A conta do Claude Code atingiu um limite de uso.', provider: 'O Claude Code recusou ou falhou na execução.' };
          throw failure(providerCode, messages[providerCode]);
        }
        if (decoded.status === 'output-limit') throw failure('limit', 'A resposta excedeu o limite.');
        if (decoded.status === 'invalid-frame' || decoded.status === 'duplicate' || decoded.status === 'closed') {
          throw failure('protocol', 'Saída do Claude Code inválida.');
        }
        return undefined;
      };
      const handle = function* (line) {
        const item = frame(line);
        if (!item) return;
        if (item.kind === 'text') {
          const event = text(item.text);
          if (event) yield event;
          return;
        }
        if (item.fallback) text(item.fallback);
        const last = flush();
        if (last) yield last;
        yield { sequence: ++sequence, type: 'completed', tokenCount: null };
        completedNormally = true;
      };

      for await (const chunk of child.stdout) {
        lifetime.throwIfAborted();
        total += chunk.length;
        if (total > outputBytes) throw failure('limit', 'A saída do Claude Code excedeu o limite.');
        pending += decode.decode(chunk, { stream: true });
        let newline;
        while ((newline = pending.indexOf('\n')) !== -1) {
          const line = pending.slice(0, newline).trim();
          pending = pending.slice(newline + 1);
          if (line) yield* handle(line);
          if (completedNormally) return;
        }
        if (Buffer.byteLength(pending) > lineBytes) throw failure('limit', 'Linha de saída grande demais.');
      }
      pending += decode.decode();
      if (pending.trim()) yield* handle(pending.trim());
      if (completedNormally) return;
      lifetime.throwIfAborted();
      throw failure('protocol', 'O Claude Code terminou sem confirmação.');
    } catch (error) {
      problem = error;
    } finally {
      lifetime.removeEventListener('abort', onAbort);
      // Nada de processo órfão: encerra o grupo e só então conta com o resultado (ou com a falta dele).
      if (!completedNormally || child.exitCode === null) terminate(child);
      const exit = await waitExit();
      if (problem && !exit && problem.name === 'AbortError') {
        problem = failure('unconfirmed', 'O processo do Claude Code não confirmou o encerramento.');
      }
      if (problem && exit?.error && !problem.code) problem = failure('unavailable', 'Não foi possível iniciar o Claude Code.');
    }
    if (problem) throw problem;
  }
}
