import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { externalTarget, findOpener, gpuFailure, gpuMode, softwareFlag, useSoftware } from '../scripts/desktop/linux-support.mjs';
import { classifyLibraries, detectDisplay, format, hasLibrary, libraryDirs, locate, maxGlibcRequired, parseLdd, runChecks } from '../scripts/desktop/diagnostico.mjs';

const linux = process.platform === 'linux';
const launcher = join(process.cwd(), 'scripts/desktop/talkbyte-launcher.sh');

test('GPU: automático por padrão, software por variável, argumento ou marcador; hardware nunca cai', () => {
  assert.equal(gpuMode({}), 'auto');
  assert.equal(gpuMode({ TALKBYTE_GPU: 'SOFTWARE' }), 'software');
  assert.equal(gpuMode({ TALKBYTE_GPU: 'qualquer' }), 'auto');
  assert.equal(useSoftware({ env: {}, argv: ['x'] }), false);
  assert.equal(useSoftware({ env: { TALKBYTE_GPU: 'software' }, argv: [] }), true);
  assert.equal(useSoftware({ env: {}, argv: [softwareFlag] }), true);
  assert.equal(useSoftware({ env: {}, argv: [], marked: true }), true);
  assert.equal(useSoftware({ env: { TALKBYTE_GPU: 'hardware' }, argv: [softwareFlag], marked: true }), false);
  assert.equal(gpuFailure({ type: 'GPU', reason: 'crashed' }), true);
  assert.equal(gpuFailure({ type: 'GPU', reason: 'launch-failed' }), true);
  assert.equal(gpuFailure({ type: 'GPU', reason: 'clean-exit' }), false);
  assert.equal(gpuFailure({ type: 'Utility', reason: 'crashed' }), false);
  assert.equal(gpuFailure(undefined), false);
});

test('links externos: só http(s) sem credenciais; abridor só se existir e for executável', () => {
  assert.equal(externalTarget('https://example.test/a?b=1'), 'https://example.test/a?b=1');
  assert.equal(externalTarget('http://example.test'), 'http://example.test/');
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'ftp://example.test', 'https://u:p@example.test', 'não é url', ''])
    assert.equal(externalTarget(bad), undefined, bad);
  assert.equal(findOpener({ PATH: '/a:/b' }, () => false), undefined);
  assert.equal(findOpener({ PATH: '/a:/b' }, path => path === '/b/xdg-open', () => true), '/b/xdg-open');
  assert.equal(findOpener({ PATH: '/b' }, () => true, () => { throw new Error('sem permissão'); }), undefined);
  assert.equal(findOpener({}), undefined);
});

test('diagnóstico: interpreta ldd, agrupa famílias e aponta o pacote', () => {
  const parsed = parseLdd([
    '\tlinux-vdso.so.1 (0x00007ffd)', '\tlibnss3.so => /usr/lib/libnss3.so (0x1)', '\tlibgbm.so.1 => not found',
    '\tlibasound.so.2 => not found', '\t/lib64/ld-linux-x86-64.so.2 (0x2)'
  ].join('\n'));
  assert.deepEqual(parsed.missing, ['libgbm.so.1', 'libasound.so.2']);
  assert.ok(parsed.found.includes('libnss3.so'));
  const byName = new Map(classifyLibraries(parsed).map(item => [item.family.name, item]));
  assert.equal(byName.get('nss (certificados e criptografia)')?.ok, true);
  assert.equal(byName.get('gbm / drm (vídeo)')?.ok, false);
  assert.deepEqual(byName.get('asound (áudio ALSA)')?.absent, ['libasound']);
});

test('diagnóstico: servidor gráfico segue a mesma regra do lançador', () => {
  const sockets = new Set(['/tmp/.X11-unix/X0', '/run/user/1000/wayland-0']);
  const exists = (path: string) => sockets.has(path);
  assert.equal(detectDisplay({ DISPLAY: ':0' }, exists, 1000).chosen, 'x11');
  assert.equal(detectDisplay({ WAYLAND_DISPLAY: 'wayland-0' }, exists, 1000).chosen, 'wayland');
  assert.match(detectDisplay({ DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' }, exists, 1000).chosen ?? '', /^auto/);
  assert.equal(detectDisplay({ DISPLAY: ':7' }, exists, 1000).chosen, undefined);
  assert.equal(detectDisplay({}, exists, 1000).chosen, undefined);
  assert.match(detectDisplay({ DISPLAY: ':0', TALKBYTE_OZONE: 'wayland' }, exists, 1000).chosen ?? '', /^x11/);
  assert.equal(detectDisplay({ TALKBYTE_OZONE: 'wayland' }, exists, 1000).chosen, undefined);
  assert.equal(detectDisplay({ TALKBYTE_OZONE: 'headless' }, exists, 1000).chosen, 'headless');
  assert.equal(detectDisplay({ DISPLAY: 'servidor:0' }, exists, 1000).x11, true);
});

test('diagnóstico: bibliotecas carregadas em tempo de execução e formatação PASSOU/FALHOU', () => {
  assert.equal(hasLibrary('libX11-xcb.so.1', ['/x', '/y'], path => path === '/y/libX11-xcb.so.1'), true);
  assert.equal(hasLibrary('libX11-xcb.so.1', ['/x'], () => false), false);
  assert.ok(libraryDirs({ LD_LIBRARY_PATH: '/opt/lib:/outra' }).slice(0, 2).join() === '/opt/lib,/outra');
  const failing = format([{ status: 'FALHOU', name: 'a', detail: 'b', fix: 'faça c' }, { status: 'AVISO', name: 'd', detail: 'e' }, { status: 'PASSOU', name: 'f', detail: 'g' }]);
  assert.equal(failing.failed, 1);
  assert.match(failing.text, /FALHOU a: b\n\s+Como resolver: faça c/);
  assert.match(failing.text, /Resultado: FALHOU \(1 falha, 1 aviso\)/);
  assert.match(format([{ status: 'PASSOU', name: 'f', detail: 'g' }]).text, /Resultado: PASSOU \(0 avisos\)/);
  assert.deepEqual(locate(['--binario', '/x/TalkByte'], '/usr/bin/node'), { binary: '/x/TalkByte', sandbox: '/x/chrome-sandbox' });
  assert.deepEqual(locate([], '/usr/bin/node'), { binary: undefined, sandbox: undefined });
});

test('diagnóstico: glibc exigida lida do binário (sem carregar o arquivo inteiro)', { skip: !linux }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'tb-glibc-'));
  try {
    const file = join(dir, 'fake');
    writeFileSync(file, Buffer.concat([Buffer.from('xx GLIBC_2.17\0GLIBC_2.31\0GLIBC_2.5\0'), Buffer.alloc(9 * 1024 * 1024), Buffer.from('GLIBC_2.34')]));
    assert.equal(maxGlibcRequired(file), '2.34');
    writeFileSync(file, 'sem versões');
    assert.equal(maxGlibcRequired(file), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('diagnóstico real roda sem janela, lista o que importa e escreve só no perfil temporário', { skip: !linux }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'tb-diag-'));
  try {
    const items = await runChecks({ env: { HOME: home, PATH: process.env.PATH, XDG_CONFIG_HOME: join(home, 'cfg') }, binary: undefined, sandbox: undefined });
    const names = items.map(item => item.name);
    for (const wanted of ['glibc', 'servidor gráfico', 'user namespaces', 'chrome-sandbox com SUID root', 'sandbox do Chromium', 'diretório de dados', 'porta loopback'])
      assert.ok(names.includes(wanted), wanted);
    const display = items.find(item => item.name === 'servidor gráfico');
    assert.equal(display?.status, 'FALHOU');
    assert.ok(display?.fix);
    assert.equal(items.find(item => item.name === 'diretório de dados')?.status, 'PASSOU');
    assert.equal(items.find(item => item.name === 'porta loopback')?.status, 'PASSOU');
    assert.ok(existsSync(join(home, 'cfg', 'TalkByte')));
    for (const item of items) assert.match(item.status, /^(PASSOU|AVISO|FALHOU)$/);
    // Diretório de dados que não dá para gravar vira FALHOU com instrução.
    writeFileSync(join(home, 'arquivo'), '');
    const blocked = await runChecks({ env: { HOME: home, XDG_CONFIG_HOME: join(home, 'arquivo'), PATH: process.env.PATH } });
    assert.equal(blocked.find(item => item.name === 'diretório de dados')?.status, 'FALHOU');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// ---- lançador (sh) ----
// Como root o lançador recusa de propósito; nesse caso os testes rodam como "nobody" via setpriv (util-linux).
function sandboxFor(): { dir: string; bin: string; run: (env: Record<string, string>, ...args: string[]) => { code: number | null; out: string; err: string }; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'tb-launch-'));
  chmodSync(dir, 0o755);
  const bin = join(dir, 'TalkByte');
  writeFileSync(bin, '#!/bin/sh\nprintf "ARGS:"; for a in "$@"; do printf " %s" "$a"; done; printf "\\n"\n', { mode: 0o755 });
  const shim = join(dir, 'shim');
  mkdirSync(shim);
  // O lançador procura chrome-sandbox ao lado do próprio script: roda uma cópia dentro do diretório de teste.
  const copy = join(dir, 'talkbyte-launcher');
  writeFileSync(copy, readFileSync(launcher), { mode: 0o755 });
  const run = (env: Record<string, string>, ...args: string[]) => {
    const full = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, TALKBYTE_BIN: bin, ...env };
    const dropped = process.getuid?.() === 0;
    const command = dropped ? 'setpriv' : 'sh';
    const argv = dropped ? ['--reuid=65534', '--regid=65534', '--clear-groups', 'sh', copy, ...args] : [copy, ...args];
    const out = spawnSync(command, argv, { env: full, encoding: 'utf8', cwd: dir });
    return { code: out.status, out: out.stdout, err: out.stderr };
  };
  return { dir, bin, run, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const canLaunch = linux && (process.getuid?.() !== 0 || spawnSync('setpriv', ['--version']).status === 0);

test('lançador: X11 sozinho, Wayland sozinho e os dois juntos escolhem o servidor certo', { skip: !canLaunch }, () => {
  const t = sandboxFor();
  try {
    writeFileSync(join(t.dir, 'chrome-sandbox'), '', { mode: 0o755 });
    // sem /tmp/.X11-unix real: DISPLAY remoto (host:N) conta como X11 acessível
    const x11 = t.run({ DISPLAY: 'servidor:0', TALKBYTE_OZONE: 'auto' }, '--no-sandbox');
    assert.equal(x11.code, 0, x11.err);
    assert.match(x11.out, /--ozone-platform=x11/);
    assert.match(x11.out, /--no-sandbox/);
    const socket = join(t.dir, 'wayland-1');
    spawnSync('python3', ['-c', 'import socket,sys; s=socket.socket(socket.AF_UNIX); s.bind(sys.argv[1])', socket]);
    assert.ok(existsSync(socket), 'socket Wayland de teste');
    const wayland = t.run({ WAYLAND_DISPLAY: socket }, '--no-sandbox');
    assert.match(wayland.out, /--ozone-platform=wayland/);
    const both = t.run({ WAYLAND_DISPLAY: socket, DISPLAY: 'servidor:0' }, '--no-sandbox');
    assert.match(both.out, /--ozone-platform-hint=auto/);
    // O usuário manda: argumento próprio não é sobrescrito.
    const own = t.run({ DISPLAY: 'servidor:0' }, '--ozone-platform=headless', '--no-sandbox');
    assert.ok(!own.out.includes('--ozone-platform=x11'));
  } finally { t.cleanup(); }
});

test('lançador: Wayland forçado sem compositor cai para X11 ou dá erro claro; sem tela, erro claro', { skip: !canLaunch }, () => {
  const t = sandboxFor();
  try {
    const fallback = t.run({ TALKBYTE_OZONE: 'wayland', WAYLAND_DISPLAY: 'wayland-inexistente', DISPLAY: 'servidor:0' }, '--no-sandbox');
    assert.equal(fallback.code, 0, fallback.err);
    assert.match(fallback.err, /não há compositor Wayland acessível.*Usando X11/);
    assert.match(fallback.out, /--ozone-platform=x11/);
    const nothing = t.run({ TALKBYTE_OZONE: 'wayland' }, '--no-sandbox');
    assert.equal(nothing.code, 1);
    assert.match(nothing.err, /nem servidor X11/);
    assert.match(nothing.err, /xvfb-run/);
    assert.equal(nothing.out, '');
    const none = t.run({}, '--no-sandbox');
    assert.equal(none.code, 1);
    assert.match(none.err, /nenhum servidor gráfico encontrado/);
    const wrongX = t.run({ DISPLAY: ':77' }, '--no-sandbox');
    assert.equal(wrongX.code, 1);
    const invalid = t.run({ TALKBYTE_OZONE: 'banana', DISPLAY: ':0' }, '--no-sandbox');
    assert.equal(invalid.code, 1);
    assert.match(invalid.err, /inválido/);
    const headless = t.run({ TALKBYTE_OZONE: 'headless' });
    assert.equal(headless.code, 0, headless.err);
    assert.match(headless.out, /--ozone-platform=headless/);
  } finally { t.cleanup(); }
});

test('lançador: sem user namespaces e sem SUID mostra o conserto e nunca acrescenta --no-sandbox', { skip: !canLaunch }, () => {
  const t = sandboxFor();
  try {
    writeFileSync(join(t.dir, 'chrome-sandbox'), '', { mode: 0o755 });
    writeFileSync(join(t.dir, 'shim', 'unshare'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const blocked = t.run({ DISPLAY: 'servidor:0', PATH: `${join(t.dir, 'shim')}:${process.env.PATH}` });
    assert.equal(blocked.code, 1);
    assert.match(blocked.err, /a sandbox do Chromium não pode iniciar/);
    assert.match(blocked.err, /chmod 4755/);
    assert.match(blocked.err, /unprivileged_userns_clone/);
    assert.match(blocked.err, /não desliga a sandbox/);
    assert.ok(!blocked.out.includes('--no-sandbox'));
    // Se a pessoa digitar --no-sandbox, a escolha é dela; o lançador não o acrescenta em nenhum outro caso.
    const optedOut = t.run({ DISPLAY: 'servidor:0' }, '--no-sandbox');
    assert.equal(optedOut.code, 0);
  } finally { t.cleanup(); }
});

test('lançador: executável ausente e biblioteca faltando no --diagnostico são explicados', { skip: !canLaunch }, () => {
  const t = sandboxFor();
  try {
    const absent = t.run({ TALKBYTE_BIN: join(t.dir, 'nao-existe') });
    assert.equal(absent.code, 1);
    assert.match(absent.err, /executável não encontrado/);
    writeFileSync(join(t.dir, 'shim', 'ldd'), '#!/bin/sh\necho "\tlibfalsa.so.9 => not found"\necho "\tlibc.so.6 => /lib/libc.so.6 (0x1)"\n', { mode: 0o755 });
    const diagnostic = t.run({ PATH: `${join(t.dir, 'shim')}:${process.env.PATH}` }, '--diagnostico');
    assert.equal(diagnostic.code, 1);
    assert.match(diagnostic.err, /FALHOU\s+bibliotecas do sistema ausentes/);
    assert.match(diagnostic.err, /libfalsa\.so\.9/);
    assert.match(diagnostic.err, /pacman -S --needed/);
    assert.ok(!diagnostic.err.includes('libc.so.6'));
  } finally { t.cleanup(); }
});

test('lançador: libX11-xcb ausente é explicado antes de o Chromium abortar sem mensagem', { skip: !canLaunch }, () => {
  const t = sandboxFor();
  try {
    const has = ['/lib', '/usr/lib', '/lib64', '/usr/lib64', '/lib/x86_64-linux-gnu', '/usr/lib/x86_64-linux-gnu', '/usr/local/lib']
      .some(dir => existsSync(join(dir, 'libX11-xcb.so.1')));
    const out = t.run({ DISPLAY: 'servidor:0' }, '--no-sandbox');
    if (has) assert.equal(out.code, 0, out.err);
    else {
      assert.equal(out.code, 1);
      assert.match(out.err, /libX11-xcb\.so\.1/);
      assert.match(out.err, /libx11-xcb1/);
    }
    const fake = join(t.dir, 'lib');
    mkdirSync(fake);
    writeFileSync(join(fake, 'libX11-xcb.so.1'), '');
    assert.equal(t.run({ DISPLAY: 'servidor:0', LD_LIBRARY_PATH: fake }, '--no-sandbox').code, 0);
  } finally { t.cleanup(); }
});

test('lançador: SUID root no chrome-sandbox dispensa user namespaces', { skip: !canLaunch || process.getuid?.() !== 0 }, () => {
  const t = sandboxFor();
  try {
    const sandbox = join(t.dir, 'chrome-sandbox');
    writeFileSync(sandbox, '');
    execFileSync('chown', ['root:root', sandbox]);
    chmodSync(sandbox, 0o4755);
    writeFileSync(join(t.dir, 'shim', 'unshare'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const ok = t.run({ DISPLAY: 'servidor:0', PATH: `${join(t.dir, 'shim')}:${process.env.PATH}` });
    assert.equal(ok.code, 0, ok.err);
  } finally { t.cleanup(); }
});

test('lançador: link simbólico (deb, AppImage, tar) acha o executável ao lado do script real', { skip: !canLaunch }, () => {
  const t = sandboxFor();
  try {
    const real = join(t.dir, 'talkbyte-launcher');
    writeFileSync(real, readFileSync(launcher), { mode: 0o755 });
    symlinkSync('talkbyte-launcher', join(t.dir, 'AppRun'));
    const dropped = process.getuid?.() === 0;
    const out = spawnSync(dropped ? 'setpriv' : join(t.dir, 'AppRun'),
      dropped ? ['--reuid=65534', '--regid=65534', '--clear-groups', join(t.dir, 'AppRun'), '--no-sandbox'] : ['--no-sandbox'],
      { env: { PATH: process.env.PATH ?? '', HOME: t.dir, DISPLAY: 'servidor:0' }, encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /ARGS: --ozone-platform=x11 .*--no-sandbox/);
  } finally { t.cleanup(); }
});

// ---- processo principal, pacotes e segurança ----
test('processo principal: sem chaveiro nem notificações, sandbox e CSP intactas, links externos com confirmação', () => {
  const main = readFileSync('scripts/desktop/main.mjs', 'utf8');
  assert.ok(main.includes("'password-store', 'basic'"));
  assert.ok(!main.includes('no-sandbox') && !main.includes('disable-setuid-sandbox') && !main.includes('disable-seccomp'));
  assert.ok(main.includes('sandbox: true') && main.includes('contextIsolation: true') && main.includes('nodeIntegration: false'));
  assert.ok(main.includes('setPermissionRequestHandler((_sender, _permission, allow) => allow(false))'));
  assert.ok(!/safeStorage|new Notification|keytar/.test(main));
  assert.ok(main.includes('findOpener(process.env)') && main.includes('shell.openExternal(target)'));
  assert.match(main, /dialog\.showMessageBox\(window, \{\s*type: 'question'/);
  assert.ok(main.includes('screen.getPrimaryDisplay().workAreaSize'));
  assert.ok(main.includes("--diagnostico") && main.includes("import('./diagnostico.mjs')"));
  assert.ok(main.includes('child-process-gone') && main.includes('softwareFlag'));
  // O único endereço aceito pelo app continua sendo o loopback.
  assert.ok(main.includes("local(url)") && main.includes("done({ cancel: true })"));
});

test('empacotamento Linux inclui lançador, diagnóstico e o .tar.gz; stage copia os módulos novos', () => {
  const stage = readFileSync('scripts/desktop/stage.mjs', 'utf8');
  for (const file of ['main.mjs', 'linux-support.mjs', 'diagnostico.mjs']) assert.ok(stage.includes(`'${file}'`), file);
  const linuxScript = readFileSync('scripts/desktop/linux.sh', 'utf8');
  assert.ok(linuxScript.includes('scripts/desktop/tarball.sh'));
  assert.ok(linuxScript.includes('ln -s talkbyte-launcher bundle/AppRun'));
  assert.ok(linuxScript.includes('Exec=/opt/talkbyte-preview/talkbyte-launcher'));
  const workflow = readFileSync('.github/workflows/desktop.yml', 'utf8');
  assert.ok(workflow.includes('packages/*.tar.gz'));
  assert.ok(workflow.includes('scripts/desktop/electron.json'));
  const launcherText = readFileSync(launcher, 'utf8');
  assert.ok(!/(^|\s)exec [^\n]*--no-sandbox/.test(launcherText.replace(/#.*$/gm, '').replace(/"[^"\n]*--no-sandbox[^"\n]*"/g, '')));
});

test('tarball.sh monta o pacote portátil sem baixar nada (conteúdo e modos)', { skip: !linux }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'tb-tar-'));
  try {
    const bundle = join(dir, 'bundle');
    mkdirSync(join(bundle, 'resources/app'), { recursive: true });
    writeFileSync(join(bundle, 'TalkByte'), '#!/bin/sh\n', { mode: 0o755 });
    writeFileSync(join(bundle, 'chrome-sandbox'), '', { mode: 0o755 });
    writeFileSync(join(bundle, 'resources/app/package.json'), '{}');
    const out = execFileSync('bash', ['scripts/desktop/tarball.sh', bundle, join(dir, 'out'), '9.9.9-test'], { encoding: 'utf8' });
    assert.match(out, /^[0-9a-f]{64}  TalkByte-9\.9\.9-test-linux-x64\.tar\.gz/);
    const listing = execFileSync('tar', ['-tvzf', join(dir, 'out/TalkByte-9.9.9-test-linux-x64.tar.gz')], { encoding: 'utf8' });
    assert.match(listing, /-rwsr-xr-x 0\/0 .*chrome-sandbox/);
    assert.match(listing, /talkbyte-launcher/);
    assert.match(listing, /talkbyte -> talkbyte-launcher/);
    assert.match(listing, /LEIAME-linux\.txt/);
    assert.match(listing, /resources\/app\/package\.json/);
    assert.ok(!/\.\.\//.test(listing));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('PKGBUILD: usa só o arquivo local com SHA-256, mantém a sandbox e não aceita SKIP', () => {
  const pkgbuild = readFileSync('scripts/desktop/arch/PKGBUILD', 'utf8');
  const helper = readFileSync('scripts/desktop/arch/empacotar.sh', 'utf8');
  assert.match(pkgbuild, /^source=\("\$_dir\.tar\.gz"\)$/m);
  assert.ok(!/https?:\/\//.test(pkgbuild.replace(/^url=.*$/m, '')));
  assert.ok(!/SKIP/.test(pkgbuild) && !/--skipinteg|--skippgpcheck|-skipchecksums/.test(helper));
  assert.match(pkgbuild, /^sha256sums=\('SUBSTITUIDO_POR_EMPACOTAR_SH'\)$/m);
  assert.ok(pkgbuild.includes('chmod 4755 "$pkgdir/opt/talkbyte-preview/chrome-sandbox"'));
  assert.ok(pkgbuild.includes('/usr/bin/talkbyte') && pkgbuild.includes('options=(\'!strip\''));
  for (const dependency of ['nss', 'gtk3', 'alsa-lib', 'libx11', 'libxkbcommon', 'at-spi2-core', 'libdrm', 'mesa']) assert.ok(pkgbuild.includes(`'${dependency}'`), dependency);
  assert.ok(helper.includes('sha256sum') && helper.includes('SHA-256 diferente'));
  assert.ok(helper.includes('"$(id -u)" != 0'));
  for (const file of ['scripts/desktop/arch/empacotar.sh', 'scripts/desktop/tarball.sh', 'scripts/desktop/talkbyte-launcher.sh'])
    execFileSync('bash', ['-n', file]);
  if (linux) {
    const dir = mkdtempSync(join(tmpdir(), 'tb-arch-'));
    try {
      // Com o SHA-256 errado, o ajudante recusa antes de chamar o makepkg.
      writeFileSync(join(dir, 'TalkByte-1.0.0-linux-x64.tar.gz'), 'conteúdo');
      const refused = spawnSync('bash', ['scripts/desktop/arch/empacotar.sh', join(dir, 'TalkByte-1.0.0-linux-x64.tar.gz'), '0'.repeat(64)], { encoding: 'utf8' });
      assert.notEqual(refused.status, 0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});
