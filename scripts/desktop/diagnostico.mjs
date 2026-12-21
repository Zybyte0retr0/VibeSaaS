// Diagnóstico do TalkByte no Linux, sem abrir janela e sem depender de systemd, D-Bus ou GPU.
// Uso: talkbyte-launcher --diagnostico [--json]   (o lançador roda este arquivo com ELECTRON_RUN_AS_NODE=1)
//      node scripts/desktop/diagnostico.mjs [--json] [--binario <caminho do Electron>]
// Cada item é PASSOU, AVISO (o app abre, mas vale ler) ou FALHOU (o app não abre) e diz o que fazer.
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readSync, statSync, statfsSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Famílias de biblioteca que o Electron carrega, com o pacote de cada distribuição.
export const families = [
  { name: 'nss (certificados e criptografia)', libs: ['libnss3', 'libnssutil3', 'libsmime3', 'libnspr4'], arch: 'nss', debian: 'libnss3' },
  { name: 'gtk3', libs: ['libgtk-3', 'libgdk-3', 'libglib-2.0', 'libgobject-2.0', 'libgio-2.0', 'libcairo', 'libpango-1.0'], arch: 'gtk3', debian: 'libgtk-3-0' },
  { name: 'atk / at-spi (acessibilidade)', libs: ['libatk-1.0', 'libatk-bridge-2.0', 'libatspi'], arch: 'at-spi2-core', debian: 'libatspi2.0-0' },
  { name: 'cups (impressão)', libs: ['libcups'], arch: 'libcups', debian: 'libcups2' },
  { name: 'gbm / drm (vídeo)', libs: ['libgbm', 'libdrm'], arch: 'mesa libdrm', debian: 'libgbm1 libdrm2' },
  { name: 'asound (áudio ALSA)', libs: ['libasound'], arch: 'alsa-lib', debian: 'libasound2 (ou libasound2t64)' },
  { name: 'xkbcommon (teclado)', libs: ['libxkbcommon'], arch: 'libxkbcommon', debian: 'libxkbcommon0' },
  { name: 'X11 (Xlib, xcb, Xrandr, Xcomposite, Xdamage, Xext, Xfixes)', libs: ['libX11', 'libxcb', 'libXrandr', 'libXcomposite', 'libXdamage', 'libXext', 'libXfixes'], arch: 'libx11 libxcb libxrandr libxcomposite libxdamage libxext libxfixes', debian: 'libx11-6 libxcb1 libxrandr2 libxcomposite1 libxdamage1 libxext6 libxfixes3' },
  { name: 'dbus (biblioteca; o serviço não é necessário)', libs: ['libdbus-1'], arch: 'dbus', debian: 'libdbus-1-3' },
  { name: 'expat / udev / fontconfig / freetype', libs: ['libexpat', 'libudev', 'libfontconfig', 'libfreetype'], arch: 'expat systemd-libs fontconfig freetype2', debian: 'libexpat1 libudev1 libfontconfig1 libfreetype6' }
];

// Interpreta a saída do `ldd`: { found: [soname], missing: [soname] }.
export function parseLdd(output) {
  const found = [];
  const missing = [];
  for (const line of output.split('\n')) {
    const miss = /^\s*(\S+)\s*=>\s*not found/.exec(line);
    if (miss) { missing.push(miss[1]); continue; }
    const ok = /^\s*(\S+)\s*=>\s*\S+/.exec(line);
    if (ok) found.push(ok[1]);
  }
  return { found, missing };
}

// Resume por família. Uma família "FALHOU" se alguma de suas bibliotecas faltar.
export function classifyLibraries({ found, missing }) {
  const has = (list, prefix) => list.some(name => name === prefix + '.so' || name.startsWith(prefix + '.so') || name.startsWith(prefix + '-'));
  return families.map(family => {
    const absent = family.libs.filter(prefix => has(missing, prefix));
    const present = family.libs.filter(prefix => has(found, prefix));
    return { family, absent, present, ok: absent.length === 0 };
  });
}

// Maior versão GLIBC_x.y que o binário exige (varre os nomes de símbolo versionados; sem carregar o arquivo inteiro).
export function maxGlibcRequired(file) {
  const fd = openSync(file, 'r');
  try {
    const chunk = Buffer.alloc(8 * 1024 * 1024);
    let best = [0, 0];
    let tail = '';
    for (;;) {
      const read = readSync(fd, chunk, 0, chunk.length, null);
      if (read === 0) break;
      const text = tail + chunk.toString('latin1', 0, read);
      for (const match of text.matchAll(/GLIBC_(\d+)\.(\d+)/g)) {
        const version = [Number(match[1]), Number(match[2])];
        if (version[0] > best[0] || (version[0] === best[0] && version[1] > best[1])) best = version;
      }
      tail = text.slice(-16);
    }
    return best[0] ? best.join('.') : undefined;
  } finally {
    closeSync(fd);
  }
}

const compare = (a, b) => {
  const [a1, a2] = a.split('.').map(Number);
  const [b1, b2] = b.split('.').map(Number);
  return a1 - b1 || a2 - b2;
};

// Mesma regra do lançador (talkbyte-launcher.sh): qual servidor gráfico o app usaria.
export function detectDisplay(env, exists = existsSync, uid = process.getuid?.() ?? 0) {
  const x11Socket = (() => {
    const display = env.DISPLAY;
    if (!display) return undefined;
    const local = /^:(\d+)/.exec(display);
    if (!local) return { remote: true };
    return { path: `/tmp/.X11-unix/X${local[1]}`, ok: exists(`/tmp/.X11-unix/X${local[1]}`) };
  })();
  const x11 = !!x11Socket && (x11Socket.remote === true || x11Socket.ok === true);
  let waylandPath;
  if (env.WAYLAND_DISPLAY) waylandPath = env.WAYLAND_DISPLAY.startsWith('/') ? env.WAYLAND_DISPLAY : join(env.XDG_RUNTIME_DIR ?? `/run/user/${uid}`, env.WAYLAND_DISPLAY);
  const wayland = !!waylandPath && exists(waylandPath);
  const requested = env.TALKBYTE_OZONE || 'auto';
  let chosen;
  if (requested === 'headless') chosen = 'headless';
  else if (requested === 'wayland') chosen = wayland ? 'wayland' : x11 ? 'x11 (Wayland pedido, sem compositor)' : undefined;
  else if (requested === 'x11') chosen = x11 ? 'x11' : undefined;
  else chosen = wayland && x11 ? 'auto (Wayland com XWayland)' : wayland ? 'wayland' : x11 ? 'x11' : undefined;
  return { x11, wayland, x11Path: x11Socket?.path, waylandPath, requested, chosen };
}

// Bibliotecas que o Electron carrega com dlopen: o ldd não as mostra e o Chromium aborta sem mensagem se faltarem.
export const runtimeLibraries = [
  { soname: 'libX11-xcb.so.1', fatal: true, arch: 'libx11', debian: 'libx11-xcb1', why: 'o Chromium aborta (SIGTRAP) ao iniciar o X11 sem ela' },
  { soname: 'libXss.so.1', fatal: false, arch: 'libxss', debian: 'libxss1', why: 'detecção de inatividade' },
  { soname: 'libXtst.so.6', fatal: false, arch: 'libxtst', debian: 'libxtst6', why: 'entrada sintética e acessibilidade' }
];

export function libraryDirs(env, readText = path => { try { return readFileSync(path, 'utf8'); } catch { return ''; } }) {
  const dirs = [...(env.LD_LIBRARY_PATH ?? '').split(':'), '/lib', '/usr/lib', '/lib64', '/usr/lib64', '/lib/x86_64-linux-gnu', '/usr/lib/x86_64-linux-gnu', '/usr/local/lib'];
  for (const line of readText('/etc/ld.so.conf').split('\n')) {
    const entry = line.trim();
    if (entry.startsWith('/')) dirs.push(entry);
  }
  return dirs.filter(Boolean);
}

export function hasLibrary(soname, dirs, exists = existsSync) {
  return dirs.some(dir => exists(join(dir, soname)));
}

const result = (status, name, detail, fix) => ({ status, name, detail, ...(fix ? { fix } : {}) });

function run(command, args, options = {}) {
  const out = spawnSync(command, args, { encoding: 'utf8', timeout: 15000, ...options });
  return { code: out.status, stdout: out.stdout ?? '', stderr: out.stderr ?? '', error: out.error };
}

const readNumber = path => { try { return Number(readFileSync(path, 'utf8').trim()); } catch { return undefined; } };

function checkGlibc(binary) {
  const version = process.report?.getReport?.().header?.glibcVersionRuntime;
  if (!version) {
    return result('FALHOU', 'glibc', 'Este sistema não usa glibc (musl, Alpine ou similar).',
      'O Electron oficial é compilado para glibc. Instale a camada de compatibilidade (gcompat/glibc) ou use uma distribuição com glibc.');
  }
  const need = binary && existsSync(binary) ? maxGlibcRequired(binary) : undefined;
  if (need && compare(version, need) < 0) {
    return result('FALHOU', 'glibc', `glibc ${version}; o Electron exige ${need} ou mais nova.`, 'Atualize o sistema (glibc) ou use uma base mais recente.');
  }
  return result('PASSOU', 'glibc', `glibc ${version}` + (need ? ` (o Electron exige ${need} ou mais nova)` : ''));
}

function checkLibraries(binary) {
  if (!binary || !existsSync(binary)) return [result('AVISO', 'bibliotecas (ldd)', 'Executável do Electron não localizado; informe --binario <caminho>.')];
  const ldd = run('ldd', [binary]);
  if (ldd.error || ldd.code === null) {
    return [result('AVISO', 'bibliotecas (ldd)', 'O comando ldd não existe; não foi possível conferir as bibliotecas. O Electron dirá o que falta ao abrir.',
      'Instale o ldd (pacote libc-bin no Debian, glibc no Arch) para o diagnóstico completo.')];
  }
  const parsed = parseLdd(ldd.stdout + ldd.stderr);
  if (parsed.found.length + parsed.missing.length === 0) {
    return [result('FALHOU', 'bibliotecas (ldd)', 'O ldd não conseguiu ler o binário: ' + (ldd.stderr || ldd.stdout).trim().slice(0, 200),
      'Confira se o arquivo é um executável x86_64 para glibc.')];
  }
  const dirs = libraryDirs(process.env);
  const runtime = runtimeLibraries.map(lib => {
    let present = hasLibrary(lib.soname, dirs);
    if (!present) present = run('ldconfig', ['-p']).stdout.includes(lib.soname);
    return present ? result('PASSOU', 'biblioteca ' + lib.soname, 'presente (carregada em tempo de execução)')
      : result(lib.fatal ? 'FALHOU' : 'AVISO', 'biblioteca ' + lib.soname, `ausente (${lib.why})`,
        `Arch: sudo pacman -S --needed ${lib.arch}  |  Debian/Ubuntu: sudo apt install ${lib.debian}`);
  });
  return [...classifyLibraries(parsed).map(({ family, absent, ok }) => ok
    ? result('PASSOU', 'biblioteca ' + family.name, 'presente')
    : result('FALHOU', 'biblioteca ' + family.name, 'ausente: ' + absent.join(', '),
      `Arch: sudo pacman -S --needed ${family.arch}  |  Debian/Ubuntu: sudo apt install ${family.debian}`)), ...runtime];
}

function checkDisplay(env) {
  const display = detectDisplay(env);
  const described = `DISPLAY=${env.DISPLAY ?? '(vazio)'}${display.x11Path ? (display.x11 ? ' (socket existe)' : ' (socket ausente)') : ''}; WAYLAND_DISPLAY=${env.WAYLAND_DISPLAY ?? '(vazio)'}${display.waylandPath ? (display.wayland ? ' (socket existe)' : ' (socket ausente)') : ''}`;
  if (display.chosen) {
    return result('PASSOU', 'servidor gráfico', `${display.chosen}. ${described}. TALKBYTE_OZONE=${display.requested}`);
  }
  return result('FALHOU', 'servidor gráfico', `Nenhum servidor X11 ou Wayland acessível. ${described}.`,
    'Rode dentro da sessão gráfica. Sem tela: xvfb-run -a <comando>. Para escolher: TALKBYTE_OZONE=x11 ou wayland.');
}

function checkSandbox(sandboxPath) {
  const out = [];
  const max = readNumber('/proc/sys/user/max_user_namespaces');
  const clone = readNumber('/proc/sys/kernel/unprivileged_userns_clone');
  const apparmor = readNumber('/proc/sys/kernel/apparmor_restrict_unprivileged_userns');
  let namespaces = max !== 0 && clone !== 0;
  let detail = `max_user_namespaces=${max ?? 'n/d'}, unprivileged_userns_clone=${clone ?? 'n/d'}, apparmor_restrict=${apparmor ?? 'n/d'}`;
  if (namespaces) {
    const probe = run('unshare', ['-U', 'true']);
    if (probe.error) detail += '; unshare ausente (não foi possível testar)';
    else if (probe.code !== 0) { namespaces = false; detail += '; unshare -U falhou'; }
    else detail += '; unshare -U funcionou';
    if (apparmor === 1) { namespaces = false; detail += ' (mas o AppArmor restringe o uso pelo Chromium)'; }
  }
  let suid = false;
  let suidDetail = 'chrome-sandbox não localizado';
  if (sandboxPath && existsSync(sandboxPath)) {
    const info = statSync(sandboxPath);
    suid = (info.mode & 0o4000) !== 0 && info.uid === 0;
    suidDetail = `${sandboxPath}: dono uid ${info.uid}, modo ${(info.mode & 0o7777).toString(8)}`;
  }
  out.push(result(namespaces ? 'PASSOU' : 'AVISO', 'user namespaces', detail,
    namespaces ? undefined : 'sudo sysctl -w kernel.unprivileged_userns_clone=1 (ou user.max_user_namespaces=15000; Ubuntu 24.04+: kernel.apparmor_restrict_unprivileged_userns=0).'));
  out.push(result(suid ? 'PASSOU' : 'AVISO', 'chrome-sandbox com SUID root', suidDetail,
    suid ? undefined : `sudo chown root:root '${sandboxPath ?? 'chrome-sandbox'}' && sudo chmod 4755 '${sandboxPath ?? 'chrome-sandbox'}'  (não funciona em pasta montada com nosuid)`));
  out.push(namespaces || suid
    ? result('PASSOU', 'sandbox do Chromium', suid ? 'SUID root disponível' : 'user namespaces disponíveis')
    : result('FALHOU', 'sandbox do Chromium', 'Nem user namespaces nem SUID: o Chromium não abre com a sandbox ligada. O TalkByte nunca a desliga sozinho.',
      'Use uma das duas soluções acima (SUID no chrome-sandbox é a mais simples em kernels sem user namespaces).'));
  return out;
}

function checkDataDirectory(env) {
  const base = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config');
  const dir = join(base, 'TalkByte');
  try {
    mkdirSync(dir, { recursive: true });
    const probe = join(dir, `.diagnostico-${process.pid}`);
    writeFileSync(probe, 'ok');
    rmSync(probe);
  } catch (error) {
    return [result('FALHOU', 'diretório de dados', `${dir} não é gravável (${error.code ?? error.message}).`,
      'Defina HOME ou XDG_CONFIG_HOME para um diretório gravável com espaço livre. Nada é apagado.')];
  }
  const items = [result('PASSOU', 'diretório de dados', `${dir} é gravável`)];
  try {
    const stats = statfsSync(dir);
    const free = Math.floor((stats.bavail * stats.bsize) / (1024 * 1024));
    items.push(free < 300
      ? result('AVISO', 'espaço livre no perfil', `${free} MiB livres`, 'Libere espaço: o banco local e o Chromium precisam de algumas centenas de MiB.')
      : result('PASSOU', 'espaço livre no perfil', `${free} MiB livres`));
  } catch { /* statfs indisponível: ignora */ }
  try {
    const shm = '/dev/shm';
    const probe = join(shm, `.talkbyte-${process.pid}`);
    writeFileSync(probe, 'ok');
    rmSync(probe);
    items.push(result('PASSOU', '/dev/shm', 'gravável'));
  } catch {
    items.push(result('AVISO', '/dev/shm', 'não gravável', 'O lançador acrescenta --disable-dev-shm-usage sozinho; sem o lançador, passe essa opção ao app.'));
  }
  return items;
}

function checkLoopback() {
  return new Promise(resolvePromise => {
    const server = createServer();
    server.once('error', error => resolvePromise(result('FALHOU', 'porta loopback', `Não foi possível abrir 127.0.0.1 (${error.code ?? error.message}).`,
      'Ative a interface local: sudo ip link set lo up (ou ifconfig lo up). O app só usa 127.0.0.1.')));
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePromise(result('PASSOU', 'porta loopback', `127.0.0.1 aceita conexões (porta de teste ${port})`)));
    });
  });
}

function extras(env) {
  const out = [];
  const gpu = existsSync('/dev/dri') && readdirSync('/dev/dri').some(name => name.startsWith('renderD') || name.startsWith('card'));
  out.push(result(gpu ? 'PASSOU' : 'AVISO', 'GPU (/dev/dri)', gpu ? 'dispositivo de vídeo encontrado' : 'sem GPU; normal em máquinas virtuais. O app cai sozinho para renderização por software.',
    gpu ? undefined : 'Nada a fazer. Para forçar: TALKBYTE_GPU=software.'));
  let available;
  try { available = Number(/MemAvailable:\s+(\d+)/.exec(readFileSync('/proc/meminfo', 'utf8'))?.[1]) / 1024; } catch { /* sem /proc */ }
  if (available !== undefined && !Number.isNaN(available)) {
    out.push(available < 700
      ? result('AVISO', 'memória disponível', `${Math.round(available)} MiB`, 'O app precisa de cerca de 500 MiB; aumente a RAM da máquina virtual.')
      : result('PASSOU', 'memória disponível', `${Math.round(available)} MiB`));
  }
  const openers = ['xdg-open', 'gio', 'kde-open', 'exo-open'].filter(name => (env.PATH ?? '').split(':').some(dir => dir && existsSync(join(dir, name))));
  out.push(openers.length
    ? result('PASSOU', 'abridor de links', openers[0])
    : result('AVISO', 'abridor de links', 'sem xdg-open; links externos mostram o endereço para copiar.', 'Instale xdg-utils (opcional).'));
  const fonts = ['/usr/share/fonts', '/usr/local/share/fonts', join(env.HOME || homedir(), '.fonts'), join(env.HOME || homedir(), '.local/share/fonts')].some(dir => {
    try { return readdirSync(dir, { recursive: true }).some(name => /\.(ttf|otf|pcf(\.gz)?|woff2?)$/i.test(String(name))); } catch { return false; }
  });
  out.push(fonts ? result('PASSOU', 'fontes', 'há fontes instaladas')
    : result('AVISO', 'fontes', 'nenhuma fonte encontrada; o texto aparecerá como quadrados.', 'Instale uma fonte (Arch: ttf-dejavu; Debian: fonts-dejavu-core).'));
  out.push(result('PASSOU', 'serviços opcionais (systemd, D-Bus, libsecret)', `systemd: ${existsSync('/run/systemd/system') ? 'sim' : 'não'}; barramento D-Bus: ${env.DBUS_SESSION_BUS_ADDRESS ? 'sim' : 'não'}. O TalkByte não depende deles: não usa chaveiro (--password-store=basic) nem notificações do sistema.`));
  return out;
}

export async function runChecks({ env = process.env, binary, sandbox } = {}) {
  const items = [];
  items.push(result(process.arch === 'x64' && process.platform === 'linux' ? 'PASSOU' : 'FALHOU', 'sistema e arquitetura',
    `${process.platform} ${process.arch}, kernel ${run('uname', ['-r']).stdout.trim() || 'n/d'}`,
    'Este pacote é Linux x86_64. Para outras arquiteturas, gere o Electron correspondente.'));
  items.push(checkGlibc(binary));
  items.push(...checkLibraries(binary));
  items.push(checkDisplay(env));
  items.push(...checkSandbox(sandbox));
  items.push(...checkDataDirectory(env));
  items.push(await checkLoopback());
  items.push(...extras(env));
  return items;
}

export function format(items) {
  const lines = ['TalkByte · diagnóstico do Linux', ''];
  for (const item of items) {
    lines.push(`${item.status.padEnd(6)} ${item.name}: ${item.detail}`);
    if (item.fix && item.status !== 'PASSOU') lines.push(`       Como resolver: ${item.fix}`);
  }
  const failed = items.filter(item => item.status === 'FALHOU').length;
  const warned = items.filter(item => item.status === 'AVISO').length;
  lines.push('', failed ? `Resultado: FALHOU (${failed} falha${failed > 1 ? 's' : ''}, ${warned} aviso${warned === 1 ? '' : 's'}). O app provavelmente não abre até corrigir as falhas.`
    : `Resultado: PASSOU (${warned} aviso${warned === 1 ? '' : 's'}).`);
  return { text: lines.join('\n'), failed };
}

// Descobre binário e chrome-sandbox: o próprio Electron (execPath) quando roda como Electron; senão --binario.
export function locate(argv, execPath) {
  const flag = argv.indexOf('--binario');
  const binary = flag >= 0 ? resolve(argv[flag + 1] ?? '') : execPath;
  const named = /(^|\/)(node|nodejs)$/.test(binary ?? '');
  return { binary: named ? undefined : binary, sandbox: binary && !named ? join(dirname(binary), 'chrome-sandbox') : undefined };
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const { binary, sandbox } = locate(argv, process.execPath);
  const items = await runChecks({ env, binary, sandbox });
  if (argv.includes('--json')) {
    console.log(JSON.stringify(items, null, 2));
    return items.some(item => item.status === 'FALHOU') ? 1 : 0;
  }
  const { text, failed } = format(items);
  console.log(text);
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
