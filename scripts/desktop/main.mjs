import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow, clipboard, dialog, screen, shell } from 'electron';
import { launchBackend, bounded, StartupFailure } from './dist/apps/web/src/desktop-host.js';
import { testProfile } from './dist/apps/web/src/desktop-profile.js';
import { externalTarget, findOpener, gpuFailure, gpuMode, softwareFlag, useSoftware } from './linux-support.mjs';

// `TalkByte --diagnostico` imprime o relatório do Linux e sai, sem janela e sem abrir o banco.
if (process.argv.includes('--diagnostico') || process.argv.includes('--diagnostic')) {
  const { main } = await import('./diagnostico.mjs');
  process.exit(await main(process.argv.slice(1)));
}

app.setName('TalkByte');
// Só para testes automatizados (--talkbyte-test-profile=<dir> ou TALKBYTE_TEST_PROFILE): diretório vazio dentro do
// tmp do sistema. Sem isso, nada muda e o perfil do usuário continua em appData/TalkByte.
try {
  const alternative = testProfile(process.argv, process.env, tmpdir(), {
    real: realpathSync,
    isEmptyDirectory: value => statSync(value).isDirectory() && readdirSync(value).length === 0
  });
  if (alternative) {
    app.setPath('appData', alternative);
    app.setPath('userData', join(alternative, 'TalkByte'));
  }
} catch (error) {
  console.error(error.message);
  app.exit(2);
}
// Linux: nada depende de chaveiro (libsecret/kwallet), D-Bus nem notificações do sistema; o Chromium degrada sem erro.
// Servidor gráfico (X11/Wayland) e sandbox são resolvidos antes, pelo lançador (talkbyte-launcher.sh).
let gpuFallback = false;
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('password-store', 'basic');
  app.commandLine.appendSwitch('disable-features', 'MediaSessionService');
  const marker = join(app.getPath('userData'), 'gpu-software');
  const marked = existsSync(marker);
  if (useSoftware({ env: process.env, argv: process.argv, marked })) {
    app.disableHardwareAcceleration();
  } else if (gpuMode(process.env) === 'auto') {
    // GPU que falha (VM, driver ausente): grava um marcador no perfil e reabre uma vez em software, sem pedir flag.
    app.on('child-process-gone', (_event, details) => {
      if (gpuFallback || !gpuFailure(details)) return;
      gpuFallback = true;
      try { mkdirSync(app.getPath('userData'), { recursive: true }); writeFileSync(marker, ''); } catch { /* perfil só leitura: vale só o argumento */ }
      void shutdown(true, [softwareFlag]);
    });
  }
}
const title = 'TalkByte · ' + app.getVersion();
const advice = {
  busy: 'Este perfil já está aberto. Feche a outra instância antes de tentar novamente.',
  unavailable: 'Não foi possível abrir o banco local. Confira o espaço livre e as permissões do perfil.',
  startup: 'A abertura do banco e do servidor local passou de 45 segundos.',
  screen: 'A interface não respondeu. Feche o aplicativo e confira a integridade da instalação.',
  lost: 'O servidor local parou. Confira o histórico antes de repetir o último envio.'
};
let backend;
let window;
let quitting = false;
let recovering = false;

async function shutdown(restart = false, extraArgs = []) {
  if (quitting) return;
  quitting = true;
  if (window && !window.isDestroyed()) window.hide();
  if (backend) {
    const closing = backend.close();
    for (;;) {
      try {
        await bounded(closing, 12000, 'slow');
        break;
      } catch (error) {
        if (error.message !== 'slow') {
          dialog.showErrorBox(title, 'Não foi possível confirmar o fechamento do banco. Confira os dados ao reabrir. (TB-CLOSE)');
          break;
        }
        const choice = await dialog.showMessageBox({
          type: 'warning', title, message: 'O banco ainda está fechando.',
          detail: 'Encerrar agora pode interromper uma gravação. Prefira aguardar. (TB-WAIT)',
          buttons: ['Aguardar', 'Encerrar agora'], defaultId: 0, cancelId: 0
        });
        if (choice.response === 1) { restart = false; break; }
      }
    }
  }
  if (restart) app.relaunch({ args: [...process.argv.slice(1), ...extraArgs.filter(item => !process.argv.includes(item))] });
  app.exit();
}

async function recover(code) {
  if (quitting || recovering) return;
  recovering = true;
  if (window && !window.isDestroyed()) window.hide();
  const result = await dialog.showMessageBox({
    type: 'warning', title, message: advice[code] ?? advice.screen,
    detail: title + ' · TB-' + code.toUpperCase() + '\nNão apague o perfil. Nenhuma operação será reenviada.',
    buttons: ['Fechar', 'Reiniciar aplicativo'], defaultId: 0, cancelId: 0
  });
  await shutdown(result.response === 1);
}

// Link externo: nunca abre sozinho. Pede confirmação e, sem abridor (xdg-open) ou se ele falhar, mostra o endereço.
let asking = false;
async function external(raw) {
  const target = externalTarget(raw);
  if (!target || asking || quitting || recovering) return;
  asking = true;
  try {
    const opener = process.platform === 'linux' ? findOpener(process.env) : 'sistema';
    const show = async detail => {
      try { clipboard.writeText(target); } catch { /* sem área de transferência */ }
      await dialog.showMessageBox(window, {
        type: 'info', title, message: 'Abra este endereço no seu navegador.',
        detail: detail + '\n\n' + target + '\n\n(O endereço foi copiado quando o sistema permite.)', buttons: ['Fechar'], defaultId: 0
      });
    };
    if (!opener) return await show('Este sistema não tem um abridor de links (xdg-open).');
    const choice = await dialog.showMessageBox(window, {
      type: 'question', title, message: 'Abrir este link no navegador?', detail: target,
      buttons: ['Cancelar', 'Abrir no navegador'], defaultId: 0, cancelId: 0
    });
    if (choice.response !== 1) return;
    try { await shell.openExternal(target); } catch { await show('Não foi possível chamar o navegador do sistema.'); }
  } finally {
    asking = false;
  }
}

async function start() {
  // Telas pequenas (ex.: 1024x768): a janela nunca passa da área útil.
  const area = screen.getPrimaryDisplay().workAreaSize;
  window = new BrowserWindow({
    title, width: Math.min(1180, area.width), height: Math.min(800, area.height), minWidth: 400, minHeight: 500,
    backgroundColor: '#09090B', autoHideMenuBar: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true,
      webSecurity: true, webviewTag: false, devTools: false, partition: 'talkbyte-preview' }
  });
  const contents = window.webContents;
  let connection;
  const local = url => connection && url.startsWith(connection.origin + '/');
  contents.setWindowOpenHandler(({ url }) => { void external(url); return { action: 'deny' }; });
  contents.on('will-navigate', (event, url) => { if (!local(url)) { event.preventDefault(); void external(url); } });
  contents.on('render-process-gone', () => void recover('screen'));
  window.on('page-title-updated', (event, name) => {
    event.preventDefault();
    window.setTitle(name.replace(/ · TalkByte$/, '') + ' · ' + title);
  });
  contents.session.setPermissionRequestHandler((_sender, _permission, allow) => allow(false));
  const style = 'body{display:grid;place-content:center;height:100vh;margin:0;background:#09090b;color:#f3f3f6;font:16px system-ui}strong{color:#ff454f}small{color:#bbb}';
  const digest = createHash('sha256').update(style).digest('base64');
  const splash = `<!doctype html><html lang="pt-BR"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${digest}'">
    <title>Iniciando</title>
    <style>${style}</style>
    <main><h1><strong>&gt;_</strong> TalkByte</h1><p role="status">Abrindo o banco e o servidor local…</p><small>${app.getVersion()}</small></main></html>`;
  await bounded(window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(splash)), 10000, 'screen');
  if (quitting || recovering) return;
  backend = launchBackend(app.getPath('appData'), () => void recover('lost'));
  connection = await bounded(backend.ready, 45000, 'startup');
  if (quitting || recovering) return;
  contents.session.webRequest.onBeforeSendHeaders((details, done) => {
    if (!local(details.url)) return done({ cancel: true });
    done({ requestHeaders: { ...details.requestHeaders, 'X-TalkByte-Desktop': connection.key } });
  });
  window.setTitle('Carregando a interface · ' + title);
  // An early click on Register can replace the login page before loadURL settles.
  // Only a permitted local navigation can take over the original startup deadline.
  const initial = connection.origin + '/';
  let localNavigation = false;
  const onNavigation = (_event, url, _inPlace, mainFrame) => {
    if (mainFrame) localNavigation = local(url) && url !== initial;
  };
  contents.on('did-start-navigation', onNavigation);
  const loaded = new Promise(resolve => {
    contents.once('did-finish-load', () => {
      if (local(contents.getURL())) resolve();
    });
  });
  const opening = window.loadURL(initial).catch(error => {
    if (error.code !== 'ERR_ABORTED' || !localNavigation) throw error;
    return loaded;
  });
  try {
    await bounded(opening, 15000, 'screen');
  } finally {
    if (!contents.isDestroyed()) contents.off('did-start-navigation', onNavigation);
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window || window.isDestroyed() || quitting || recovering) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('before-quit', event => {
    event.preventDefault();
    void shutdown();
  });
  app.on('window-all-closed', () => void shutdown());
  app.whenReady().then(start).catch(error => recover(error instanceof StartupFailure ? error.message : 'screen'));
}
