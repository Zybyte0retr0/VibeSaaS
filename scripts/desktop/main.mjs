import { createHash } from 'node:crypto';
import { readdirSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow, dialog } from 'electron';
import { launchBackend, bounded, StartupFailure } from './dist/apps/web/src/desktop-host.js';
import { testProfile } from './dist/apps/web/src/desktop-profile.js';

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

async function shutdown(restart = false) {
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
  if (restart) app.relaunch();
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

async function start() {
  window = new BrowserWindow({
    title, width: 1180, height: 800, minWidth: 400, minHeight: 500,
    backgroundColor: '#09090B', autoHideMenuBar: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true,
      webSecurity: true, webviewTag: false, devTools: false, partition: 'talkbyte-preview' }
  });
  const contents = window.webContents;
  let connection;
  const local = url => connection && url.startsWith(connection.origin + '/');
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => { if (!local(url)) event.preventDefault(); });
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
