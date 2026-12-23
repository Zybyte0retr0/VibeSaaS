import { spawn } from 'node:child_process';
import { elevatedWarning, privilegeState } from './privilege.mjs';
import { arch, freemem, platform } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { ollamaInventory, validateOllama } from './adapters/ollama-validation.mjs';
import { createOllamaAdapter } from './adapters/ollama.mjs';
import { pairingStatus, readDevice, setupDeviceDirectory } from './private-device.mjs';

async function health() {
  try {
    const { origin } = await readDevice();
    const response = await fetch(new URL('/health', origin), { redirect: 'error', signal: AbortSignal.timeout(3000) });
    await response.body?.cancel();
    return response.ok ? 'reachable' : 'unavailable';
  } catch { return 'unavailable'; }
}

async function agents() {
  const registry = new URL('./providers.mjs', import.meta.url);
  try {
    const { inspectProviders } = await import(registry);
    return await inspectProviders();
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || error.url !== registry.href) throw error;
    const status = await createOllamaAdapter().detect();
    return [{ id: 'ollama', availability: status.available ? 'available' : 'unavailable',
      version: status.version ?? null }];
  }
}

function bridge(args) {
  return new Promise((resolve, reject) => {
    const entry = fileURLToPath(new URL('./bridge.mjs', import.meta.url));
    const child = spawn(process.execPath, [entry, ...args], { stdio: 'inherit' });
    // O Ctrl+C chega aos dois processos: este espera o filho encerrar com calma antes de devolver o terminal.
    const wait = () => {};
    process.on('SIGINT', wait);
    child.once('error', error => { process.off('SIGINT', wait); reject(error); });
    child.once('exit', code => { process.off('SIGINT', wait); resolve(code ?? 1); });
  });
}

const help = `TalkByte Bridge

  setup                 Prepara o armazenamento privado.
  status                Mostra o estado local de pareamento sem credenciais.
  doctor [--network]    Diagnóstico local. --network consulta /health sem token.
  agents                Consulta provedores anunciáveis no computador.
  validate-ollama [MODELO [complete|cancel|revoke]]  Testa um modelo local autorizado.
  pair ORIGEM NOME      Pareia usando o código solicitado no terminal.
  start [MODELO]        Sem modelo, envia heartbeat. Com modelo, atende pedidos do Ollama até Ctrl+C.
  start-claude [MODELO] Atende pedidos do Claude Code (CLI na sua conta) até Ctrl+C. MODELO: default, sonnet, opus ou haiku.
  start-codex [MODELO]  Atende pedidos do Codex (CLI na sua conta) até Ctrl+C. MODELO: default ou os de TALKBYTE_CODEX_MODELS.
  start --once          Envia um heartbeat e retorna.
  review-status         Revisa uma solicitação de status.
  review-session        Revisa uma sessão de diagnóstico.

Use Ctrl+C para encerrar o processo em primeiro plano.
`;

async function main([command, ...args]) {
  if (!command || command === 'help' || command === '--help') return console.log(help);
  if (command === 'setup' && !args.length) {
    await setupDeviceDirectory();
    return console.log('Armazenamento privado preparado. Use pair para parear.');
  }
  if (command === 'status' && !args.length) return console.log(JSON.stringify({ pairing: await pairingStatus() }));
  if (command === 'agents' && !args.length) return console.log(JSON.stringify(await agents(), null, 2));
  if (command === 'validate-ollama' && args.length <= 2) {
    const [model, mode] = args;
    if (!model) return console.log(JSON.stringify(await ollamaInventory(), null, 2));
    if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error('A validação exige autorização em um terminal local.');
    const terminal = createInterface({ input: process.stdin, output: process.stderr });
    try {
      const result = await validateOllama({ model, mode, approve: async selection => {
        console.error(JSON.stringify(selection, null, 2));
        return (await terminal.question('Autorizar a geração local de teste? Digite SIM: ')).trim() === 'SIM';
      } });
      console.log(JSON.stringify(result, null, 2));
      if (!['completed', 'local-cancelled', 'local-revoked'].includes(result.status)) process.exitCode = 1;
      return;
    } finally {
      terminal.close();
    }
  }
  if (command === 'doctor' && (!args.length || (args.length === 1 && args[0] === '--network'))) {
    const pairing = await pairingStatus();
    const report = {
      platform: platform(), architecture: arch(), node: process.versions.node,
      availableMemoryMiB: Math.floor(freemem() / (1024 * 1024)), privilege: privilegeState(), pairing,
      connectivity: args.length && pairing === 'configured' ? await health() : 'not-checked',
      agents: await agents()
    };
    return console.log(JSON.stringify(report, null, 2));
  }
  if (['pair', 'start', 'start-claude', 'start-codex'].includes(command) && privilegeState() === 'elevated') console.error(elevatedWarning);
  if (command === 'pair' && args.length === 2) process.exitCode = await bridge([command, ...args]);
  else if (command === 'start' && args.length <= 1) {
    const [model] = args;
    process.exitCode = await bridge(model && model !== '--once' ? ['agent-remote', model] : ['connect', ...args]);
  } else if (command === 'start-claude' && args.length <= 1) {
    if (privilegeState() === 'elevated') throw new Error('Não execute o Claude Code com privilégios elevados. Abra um terminal comum.');
    process.exitCode = await bridge(['agent-remote-claude', ...args]);
  } else if (command === 'start-codex' && args.length <= 1) {
    if (privilegeState() === 'elevated') throw new Error('Não execute o Codex com privilégios elevados. Abra um terminal comum.');
    process.exitCode = await bridge(['agent-remote-codex', ...args]);
  } else if (['review-status', 'review-session'].includes(command) && !args.length) {
    process.exitCode = await bridge([command]);
  } else throw new Error('Comando ou argumentos inválidos. Use --help.');
}

try { await main(process.argv.slice(2)); }
catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
