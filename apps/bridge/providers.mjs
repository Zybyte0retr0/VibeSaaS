import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { claudeCodeModels, resolveClaudeCommand } from './adapters/claude-code.mjs';
import { codexModels, resolveCodexCommand } from './adapters/codex.mjs';
import { createOllamaAdapter } from './adapters/ollama.mjs';

const run = promisify(execFile);
const providers = {
  codex: { id: 'codex', name: 'OpenAI Codex', category: 'local-coding-agent', binary: 'codex', contract: 'app-server' },
  claude: { id: 'claude-code', name: 'Claude Code', category: 'local-coding-agent', binary: 'claude', contract: 'cli-stream-json' }
};

const limits = {
  maxBuffer: 4096, timeout: 1500, windowsHide: true, encoding: 'utf8'
};

function versionFromOutput(stdout) {
  if (typeof stdout !== 'string') return null;
  const version = /^(?:codex-cli\s+)?v?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)(?:\s+\(Claude Code\))?$/.exec(stdout.trim())?.[1];
  return version && version.length <= 50 ? version : null;
}

async function probeCli(provider) {
  // Only local version discovery. Do not pass API keys or launch agent sessions.
  const env = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'PATHEXT']) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  const binary = provider.id === 'claude-code' ? resolveClaudeCommand() : provider.id === 'codex' ? resolveCodexCommand() : provider.binary;
  const { stdout } = await run(binary, ['--version'], { ...limits, env });
  return versionFromOutput(stdout);
}

async function describeCli(provider, inspectVersion) {
  const { id, name, category, contract } = provider;
  try {
    const version = await inspectVersion(provider);
    if (typeof version !== 'string' || versionFromOutput(version) !== version) throw new Error('Invalid version');
    return {
      id, name, category, contract, version, availability: 'installed', authentication: 'unchecked',
      capabilities: ['version-probe'], operations: [], events: [], cancellation: 'not-enabled',
      restrictions: ['contract-verification-only']
    };
  } catch {
    return {
      id, name, category, contract, version: null, availability: 'unavailable', authentication: 'unchecked',
      capabilities: [], operations: [], events: [], cancellation: 'not-enabled',
      restrictions: ['cli-missing-or-version-probe-failed', 'contract-verification-only']
    };
  }
}

// Claude Code: a versão reconhecida da CLI é a única evidência. Login e uso reais só aparecem na execução aprovada no terminal.
async function describeClaude(inspectVersion) {
  const base = await describeCli(providers.claude, inspectVersion);
  if (base.availability !== 'installed') return base;
  return {
    ...base, models: [...claudeCodeModels], capabilities: ['version-probe', 'text-streaming'],
    operations: ['agent.text.generate'], events: ['text', 'completed'], cancellation: 'process-kill',
    restrictions: ['uses-own-login', 'no-tools', 'no-project-access', 'verified-with-simulated-binary']
  };
}

// Codex: a versão reconhecida é a única evidência. Login e uso reais só aparecem na execução aprovada no terminal.
async function describeCodex(inspectVersion) {
  const base = await describeCli(providers.codex, inspectVersion);
  if (base.availability !== 'installed') return base;
  return {
    ...base, models: [...codexModels()], capabilities: ['version-probe', 'text-streaming'],
    operations: ['agent.text.generate'], events: ['text', 'completed'], cancellation: 'process-kill',
    restrictions: ['uses-own-login', 'read-only-sandbox', 'approvals-denied', 'no-tools', 'no-project-access', 'verified-with-simulated-binary']
  };
}

async function describeOllama(ollama) {
  const base = {
    id: 'ollama', name: 'Ollama', category: 'local-model', contract: 'loopback-http',
    authentication: 'local-endpoint', restrictions: ['local-models-only', 'no-tools', 'no-project-access']
  };
  let version = null;
  try {
    const detection = await ollama.detect();
    if (!detection.available || typeof detection.version !== 'string' || !/^[\w.+-]{1,40}$/.test(detection.version)) {
      throw new Error('Endpoint unavailable');
    }
    version = detection.version;
    const models = [...new Set(await ollama.models())].slice(0, 100);
    return {
      ...base, version, availability: models.length ? 'local-models-listed' : 'no-local-models', models,
      capabilities: models.length ? ['version-probe', 'local-model-list', 'text-streaming'] : ['version-probe', 'local-model-list'],
      operations: models.length ? ['agent.text.generate'] : [],
      events: models.length ? ['text', 'completed'] : [],
      cancellation: models.length ? 'transport-only' : 'not-enabled'
    };
  } catch {
    return {
      ...base, version, availability: version ? 'model-list-unavailable' : 'unavailable', models: [],
      capabilities: version ? ['version-probe'] : [], operations: [], events: [], cancellation: 'not-enabled'
    };
  }
}

export async function inspectProviders({ ollama = createOllamaAdapter(), inspectVersion = probeCli } = {}) {
  const [local, codex, claude] = await Promise.all([
    describeOllama(ollama), describeCodex(inspectVersion), describeClaude(inspectVersion)
  ]);
  return {
    version: 1,
    providers: [
      local, codex, claude,
      {
        id: 'codex-cloud', name: 'Codex Cloud', category: 'cloud-agent', contract: 'pending',
        version: null, availability: 'not-configured', authentication: 'unchecked',
        capabilities: [], operations: [], events: [], cancellation: 'not-enabled',
        restrictions: ['no-verified-public-integration']
      }
    ]
  };
}

export async function printProviders() {
  console.log(JSON.stringify(await inspectProviders(), null, 2));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await printProviders();
}
