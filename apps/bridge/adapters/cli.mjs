import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const run = promisify(execFile);
const executables = new Map([['claude-code','claude'], ['codex','codex']]);

const extraEnvironment = new Set(['TALKBYTE_APPROVAL_URL','TALKBYTE_APPROVAL_TOKEN']);

// Run only on explicit local selection. No shell, provider keys or Bridge credentials.
function environment(extra = {}) {
  const base = Object.fromEntries(['PATH','HOME','USERPROFILE','SystemRoot','APPDATA','LOCALAPPDATA','TMP','TEMP','LANG']
    .filter(key => process.env[key]).map(key => [key, process.env[key]]));
  // Closed list: nothing else can reach the child, even from trusted callers.
  for (const [key, value] of Object.entries(extra)) {
    if (!extraEnvironment.has(key) || typeof value !== 'string' || value.length > 512) throw new Error('Variável não permitida.');
    base[key] = value;
  }
  return base;
}

// folders: the adapter can also run inside an authorized folder, relaying each permission request.
export function cliIdentity(id, { folders = false } = {}) {
  const binary = executables.get(id);
  const options = { env: environment(), timeout: 2500, maxBuffer: 4096, windowsHide: true };
  return {
    id, kind: 'cli', contractVersion: 3,
    async detect() {
      const { stdout } = await run(binary, ['--version'], options);
      const version = /^(?:codex-cli )?v?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)(?: \(Claude Code\))?$/.exec(stdout.trim())?.[1];
      const help = await run(binary, id === 'codex' ? ['app-server','--help'] : ['--help'],
        { ...options, maxBuffer:65536 });
      const flags = id === 'codex' ? ['--listen','--config'] :
        ['--tools','--permission-mode','--disable-slash-commands','--strict-mcp-config','--no-session-persistence','--include-partial-messages',
          ...(folders ? ['--permission-prompt-tool'] : [])];
      return { version, available: Boolean(version) && flags.every(flag => help.stdout.includes(flag)) };
    },
    async authStatus() {
      // Only the exit code leaves the local status check.
      const args = id === 'codex' ? ['login','status'] : ['auth','status'];
      return new Promise(resolve => {
        const child = spawn(binary, args, { ...options, stdio:'ignore' });
        child.once('error', () => resolve('unknown'));
        child.once('close', code => resolve(code === 0 ? 'ok' : code === 1 ? 'missing' : 'unknown'));
      });
    },
    capabilities: () => ['detect','auth.status','chat.text','cancel', ...(folders ? ['approval.relay'] : [])],
    cancel(controller) { controller.abort(); return 'requested'; }
  };
}

async function* frames(stdout, limit = 512) {
  let pending = Buffer.alloc(0);
  let count = 0;
  let size = 0;
  for await (const chunk of stdout) {
    if ((size += chunk.length) > 2_097_152) throw new Error('Fluxo excessivo.');
    pending = Buffer.concat([pending, chunk]);
    for (let end; (end = pending.indexOf(10)) >= 0;) {
      if (end > 65536 || ++count > limit) throw new Error('Evento excessivo.');
      const line = pending.toString('utf8', 0, end);
      pending = pending.subarray(end + 1);
      yield JSON.parse(line);
    }
    if (pending.length > 65536) throw new Error('Evento excessivo.');
  }
  if (pending.length) throw new Error('Evento incompleto.');
}

// SIGKILL is delivered asynchronously: wait (bounded) for the exit so the process is gone before the adapter reports a result or the directory is removed.
async function terminate(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGKILL');
  let timer;
  await Promise.race([exited, new Promise(resolve => { timer = setTimeout(resolve, 2000); })]);
  clearTimeout(timer);
}

// With options.cwd (an authorized folder) nothing is created or removed. Without it the process runs in a private empty directory.
export async function* exchange(id, args, signal, protocol, options = {}) {
  const own = options.cwd === undefined;
  if (!own && (typeof options.cwd !== 'string' || !isAbsolute(options.cwd))) throw new Error('Pasta inválida.');
  const cwd = own ? await mkdtemp(join(tmpdir(),'talkbyte-text-')) : options.cwd;
  let child;
  try {
    signal.throwIfAborted();
    child = spawn(executables.get(id), args, { cwd, env: environment(options.env), windowsHide:true,
      signal, killSignal:'SIGKILL', stdio:['pipe','pipe','ignore'] });
    child.on('error', () => child.stdout.destroy());
    child.stdin.on('error', () => child.stdout.destroy());
    const send = value => {
      signal.throwIfAborted();
      if (typeof value === 'string') child.stdin.end(value);
      else child.stdin.write(JSON.stringify(value) + '\n');
    };
    yield* protocol(send, frames(child.stdout, options.maxFrames));
  } catch {
    signal.throwIfAborted();
    throw new Error('Falha no protocolo local.');
  } finally {
    if (child) await terminate(child);
    if (own) await rmdir(cwd).catch(() => {});
  }
}
