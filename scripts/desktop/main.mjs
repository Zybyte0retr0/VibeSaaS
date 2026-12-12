import { app, BrowserWindow, dialog } from 'electron';
import { startDesktop } from './dist/apps/web/src/desktop.js';

app.setName('TalkByte');
let runtime;
let window;
let quitting = false;
async function shutdown() {
  if (quitting) return;
  quitting = true;
  try { await runtime?.close(); } finally { app.exit(); }
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('before-quit', event => {
    event.preventDefault();
    void shutdown();
  });
  app.on('window-all-closed', () => void shutdown());
  app.whenReady().then(async () => {
    runtime = await startDesktop(app.getPath('appData'));
    const { origin, key } = runtime;
    window = new BrowserWindow({
      title: 'TalkByte', width: 1180, height: 800, minWidth: 400, minHeight: 500,
      backgroundColor: '#090b0a', autoHideMenuBar: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true,
        webSecurity: true, webviewTag: false, devTools: false, partition: 'talkbyte-preview' }
    });
    const contents = window.webContents;
    const local = url => url.startsWith(origin + '/');
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event, url) => { if (!local(url)) event.preventDefault(); });
    contents.session.setPermissionRequestHandler((_sender, _permission, allow) => allow(false));
    contents.session.webRequest.onBeforeSendHeaders((details, done) => {
      if (!local(details.url)) return done({ cancel: true });
      done({ requestHeaders: { ...details.requestHeaders, 'X-TalkByte-Desktop': key } });
    });
    await window.loadURL(origin + '/');
  }).catch(async () => {
    dialog.showErrorBox('TalkByte', 'Falha ao iniciar. Verifique espaço, permissões do perfil e outras instâncias.');
    await shutdown();
  });
}
