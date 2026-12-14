import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Notification, shell } from 'electron';
import { launchBackend, bounded, StartupFailure } from './dist/apps/web/src/desktop-host.js';
import { createDesktopAlerts, desktopAlertText } from './dist/apps/web/src/desktop-alerts.js';
import { createDesktopFolders } from './dist/apps/web/src/desktop-folders.js';
import { createDesktopMusic } from './dist/apps/web/src/desktop-music.js';
import { bridgeDirectory } from './apps/bridge/private-device.mjs';
import { folderStore, FolderError } from './apps/bridge/folders.mjs';
import { closeMediaHelper, handleMusic } from './apps/bridge/music.mjs';

app.setName('TalkByte');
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
let connection;

// Only the trusted window, on the local origin, may ask for one fixed-text alert per notice.
const alerts = createDesktopAlerts({
  trusted: () => window && !window.isDestroyed() && connection && !quitting
    ? { id: window.webContents.id, origin: connection.origin } : undefined,
  show: () => {
    if (!Notification.isSupported()) return false;
    const note = new Notification({ title: 'TalkByte', body: desktopAlertText });
    note.on('click', () => {
      if (quitting || !window || window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      window.webContents.send('talkbyte:open-notices');
    });
    note.show();
    return true;
  }
});
ipcMain.on('talkbyte:notice', (event, id) => {
  alerts.handle({ sender: event.sender.id, mainFrame: event.senderFrame === event.sender.mainFrame,
    url: event.senderFrame?.url ?? '', id });
});

// Authorized folders: the renderer only sees opaque ids and labels, never absolute paths.
const folderGate = createDesktopFolders({
  trusted: () => window && !window.isDestroyed() && connection && !quitting
    ? { id: window.webContents.id, origin: connection.origin } : undefined
});
const publicFolder = ({ id, label }) => ({ id, label });
ipcMain.handle('talkbyte:folders', async (event, request) => {
  const call = folderGate.authorize({ sender: event.sender.id, mainFrame: event.senderFrame === event.sender.mainFrame,
    url: event.senderFrame?.url ?? '', action: request?.action, id: request?.id });
  if (!call) return { error: 'Solicitação não autorizada.' };
  const store = folderStore(bridgeDirectory);
  try {
    if (call.action === 'list') return { folders: (await store.list()).map(publicFolder) };
    if (call.action === 'remove') return { removed: await store.remove(call.id) };
    const chosen = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'dontAddToRecent'] });
    if (chosen.canceled || !chosen.filePaths[0]) return { cancelled: true };
    const entry = await store.add(chosen.filePaths[0], { protectedPaths: [bridgeDirectory, app.getPath('userData')] });
    return { folder: publicFolder(entry) };
  } catch (error) {
    return { error: error instanceof FolderError ? error.message : 'Não foi possível concluir a operação.' };
  }
});

// Music: only detects and opens the official apps and drives the OS media session. No audio, no service API.
const musicGate = createDesktopMusic({
  trusted: () => window && !window.isDestroyed() && connection && !quitting
    ? { id: window.webContents.id, origin: connection.origin } : undefined
});
ipcMain.handle('talkbyte:music', async (event, request) => {
  const call = musicGate.authorize({ sender: event.sender.id, mainFrame: event.senderFrame === event.sender.mainFrame,
    url: event.senderFrame?.url ?? '', action: request?.action, provider: request?.provider,
    control: request?.control });
  if (!call) return { error: 'Solicitação não autorizada.' };
  try {
    return await handleMusic(call, { openExternal: uri => shell.openExternal(uri),
      psScript: fileURLToPath(new URL('./media-session.ps1', import.meta.url)) });
  } catch { return { state: 'unavailable' }; }
});

async function shutdown(restart = false) {
  if (quitting) return;
  quitting = true;
  alerts.close();
  folderGate.close();
  musicGate.close();
  closeMediaHelper();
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
      webSecurity: true, webviewTag: false, devTools: false, partition: 'talkbyte-preview',
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)) }
  });
  const contents = window.webContents;
  const local = url => connection && url.startsWith(connection.origin + '/');
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => { if (!local(url)) event.preventDefault(); });
  contents.on('render-process-gone', () => void recover('screen'));
  window.on('page-title-updated', (event, name) => {
    event.preventDefault();
    window.setTitle(name.replace(/ · TalkByte$/, '') + ' · ' + title);
  });
  contents.session.setPermissionRequestHandler((_sender, _permission, allow) => allow(false));
  contents.session.setPermissionCheckHandler(() => false);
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
