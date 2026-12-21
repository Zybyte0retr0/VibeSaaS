// Prova a queda automática para renderização por software (Linux): abre o app com um perfil temporário, mata o
// processo de GPU com SIGKILL e confirma que (1) o app grava o marcador `gpu-software` no perfil e (2) reabre uma
// vez, com --talkbyte-software-render, sem nenhuma flag manual. Depois encerra tudo.
// Uso (sob Xvfb ou outro servidor gráfico): node tests/desktop-gpu-fallback.mjs <TalkByte ou talkbyte-launcher>
// Roda como usuário comum (o lançador recusa root). Imprime PASSOU ou FALHOU.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const executable = process.argv[2] && resolve(process.argv[2]);
if (!executable) { console.error('Informe o executável.'); process.exit(2); }
const home = await mkdtemp(join(tmpdir(), 'tb-gpu-'));
const inherited = { ...process.env };
delete inherited.ELECTRON_RUN_AS_NODE;
const env = { ...inherited, HOME: home, XDG_CONFIG_HOME: join(home, 'config'), TALKBYTE_GPU: 'auto', LANG: 'C.UTF-8' };
spawn(executable, process.env.TALKBYTE_FALLBACK_ARGS ? process.env.TALKBYTE_FALLBACK_ARGS.split(' ') : [], { env, cwd: home, stdio: 'ignore', detached: true }).unref();

// Os filhos do Chromium reescrevem a linha de comando (argumentos separados por espaço, não por NUL).
const words = item => item.cmd.join(' ').split(' ');
const has = (item, flag) => words(item).includes(flag);

// Processos do teste: os que têm o perfil temporário como diretório de trabalho e seus descendentes.
function mine() {
  const table = new Map();
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'latin1');
      const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      const cmd = readFileSync(`/proc/${name}/cmdline`, 'latin1').split('\0');
      // O diretório de trabalho é o perfil temporário e é herdado pela reabertura (o ambiente não: o Chromium o reescreve).
      let marked = false;
      try { marked = readlinkSync(`/proc/${name}/cwd`) === home; } catch { /* outro usuário */ }
      table.set(Number(name), { pid: Number(name), parent, cmd, marked });
    } catch { /* processo terminou */ }
  }
  const own = new Set([...table.values()].filter(item => item.marked).map(item => item.pid));
  let grew = true;
  while (grew) {
    grew = false;
    for (const item of table.values()) if (!own.has(item.pid) && own.has(item.parent)) { own.add(item.pid); grew = true; }
  }
  return [...own].map(pid => table.get(pid)).filter(Boolean);
}
async function until(description, probe, limit = 60000) {
  const stop = Date.now() + limit;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > stop) throw new Error('Tempo esgotado: ' + description);
    await delay(250);
  }
}
let failure;
try {
  const gpu = await until('processo de GPU', () => mine().find(item => has(item, '--type=gpu-process')));
  console.log('ok     GPU iniciada (pid ' + gpu.pid + ')');
  const before = mine().filter(item => has(item, '--talkbyte-software-render')).length;
  process.kill(gpu.pid, 'SIGKILL');
  const marker = join(env.XDG_CONFIG_HOME, 'TalkByte', 'gpu-software');
  await until('marcador no perfil', () => existsSync(marker), 30000);
  console.log('ok     marcador gravado: ' + marker);
  await until('reabertura em software', () => mine().find(item => has(item, '--talkbyte-software-render')) && mine().filter(item => has(item, '--talkbyte-software-render')).length > before, 60000);
  console.log('ok     app reaberto com --talkbyte-software-render');
  // A reabertura em software não deve ter processo de GPU de hardware em loop: espera um pouco e confere que há uma só janela principal.
  await delay(4000);
  const mains = mine().filter(item => !words(item).some(part => part.startsWith('--type=')) && has(item, '--talkbyte-software-render'));
  if (mains.length !== 1) throw new Error('Esperava uma instância reaberta, achei ' + mains.length);
  console.log('ok     uma única reabertura (sem laço)');
} catch (error) {
  failure = error;
} finally {
  for (let round = 0; round < 6 && mine().length; round++) {
    for (const item of mine()) { try { process.kill(item.pid, 'SIGKILL'); } catch { /* já saiu */ } }
    await delay(500);
  }
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
if (failure) console.log('FALHOU ' + failure.message);
console.log(failure ? 'FALHOU' : 'PASSOU');
process.exit(failure ? 1 : 0);
