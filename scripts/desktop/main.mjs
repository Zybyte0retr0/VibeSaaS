import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, session, utilityProcess } from 'electron';
import { confirmationDocument, confirmationStyle, createBridgeSupervisor, decisionUrl, parseAction, parseSettings, trustedSender }
  from './dist/apps/web/src/desktop-bridge.js';
import { launchBackend, bounded, StartupFailure } from './dist/apps/web/src/desktop-host.js';
import { testProfile } from './dist/apps/web/src/desktop-profile.js';

app.setName('TalkByte');
// O corretor ortográfico do Chromium baixa dicionários de um servidor do Google. O app local não fala com terceiros: em toda
// sessão o endereço de download vira um loopback que o Chromium recusa (porta 9). No Windows o corretor nativo do sistema
// continua ligado; nos demais não há corretor nativo, então o corretor é desligado.
function noThirdParty(target) {
  target.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:9/');
  if (process.platform !== 'win32') target.setSpellCheckerEnabled(false);
}
app.on('session-created', noThirdParty);
// Notificações do Windows usam este identificador.
app.setAppUserModelId('TalkByte');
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
let bridge;
let window;
let connection;
let quitting = false;
let recovering = false;

async function shutdown(restart = false) {
  if (quitting) return;
  quitting = true;
  if (window && !window.isDestroyed()) window.hide();
  // O Bridge sai antes do servidor: nada fica órfão nem continua pedindo a um servidor fechado.
  await bridge?.close().catch(() => {});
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

const bridgeHome = () => join(app.getPath('userData'), 'bridge');
const settingsFile = () => join(app.getPath('userData'), 'bridge-settings.json');
const webPreferences = { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false, devTools: false };

// Confirmação em janela do processo principal: outra página, outra partição, sem script e sem preload. A página do TalkByte
// não tem como alcançá-la. Sem botão pré-selecionado; Esc ou fechar recusam; cliques nos primeiros 700 ms não contam.
function confirm(request, signal) {
  return new Promise(resolve => {
    if (quitting || signal.aborted || !window || window.isDestroyed()) return resolve(false);
    if (window.isMinimized()) window.restore();
    window.show();
    window.flashFrame(true);
    const dialogWindow = new BrowserWindow({
      parent: window, modal: true, show: false, width: 660, height: request.text === undefined ? 320 : 600, useContentSize: true,
      title: request.title, backgroundColor: '#000000', minimizable: false, maximizable: false, autoHideMenuBar: true,
      webPreferences: { ...webPreferences, javascript: false, partition: 'talkbyte-confirm' }
    });
    let answer = false;
    let ready = Infinity;
    const close = () => { if (!dialogWindow.isDestroyed()) dialogWindow.destroy(); };
    signal.addEventListener('abort', close, { once: true });
    const contents = dialogWindow.webContents;
    dialogWindow.setMenu(null);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.session.setPermissionRequestHandler((_sender, _permission, allow) => allow(false));
    // Nada desta janela vai à rede; o clique num dos dois links é a resposta.
    contents.session.webRequest.onBeforeRequest((details, done) => done({ cancel: !details.url.startsWith('data:') }));
    contents.on('will-navigate', event => {
      event.preventDefault();
      if (Date.now() < ready) return;
      answer = event.url === decisionUrl + 'accept';
      close();
    });
    contents.on('before-input-event', (_event, input) => { if (input.key === 'Escape') close(); });
    dialogWindow.once('closed', () => {
      signal.removeEventListener('abort', close);
      if (window && !window.isDestroyed()) window.flashFrame(false);
      resolve(answer);
    });
    dialogWindow.once('ready-to-show', () => { ready = Date.now() + 700; dialogWindow.show(); });
    const hash = createHash('sha256').update(confirmationStyle).digest('base64');
    dialogWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(confirmationDocument(request, hash))).catch(close);
  });
}

function startBridge() {
  let stored;
  try { stored = readFileSync(settingsFile(), 'utf8'); } catch { /* primeira execução */ }
  const env = { ...process.env, TALKBYTE_BRIDGE_DIR: bridgeHome() };
  // O Bridge só fala com loopback: nenhum proxy do ambiente entra no caminho.
  delete env.NODE_USE_ENV_PROXY;
  bridge = createBridgeSupervisor({
    fork: () => utilityProcess.fork(fileURLToPath(new URL('./bridge/app-agent.mjs', import.meta.url)), [],
      { serviceName: 'TalkByte Bridge', stdio: 'ignore', env }),
    confirm,
    settings: parseSettings(stored),
    save: settings => { try { writeFileSync(settingsFile(), JSON.stringify(settings), { mode: 0o600 }); } catch { /* só preferências */ } },
    computer: hostname().replace(/[\u0000-\u001f]/g, '').slice(0, 60) || 'Meu computador'
  });
  ipcMain.handle('talkbyte:bridge', (event, payload) => {
    const frame = event.senderFrame;
    const request = parseAction(payload);
    if (!request || event.sender !== window?.webContents || !trustedSender(frame?.url, connection?.origin, frame?.parent === null)) {
      throw new Error('Pedido recusado.');
    }
    return bridge.handle(request);
  });
}

async function start() {
  window = new BrowserWindow({
    title, width: 1180, height: 800, minWidth: 400, minHeight: 500,
    backgroundColor: '#09090B', autoHideMenuBar: true,
    webPreferences: { ...webPreferences, partition: 'talkbyte-preview', preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)) }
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
  // Só notificações, só para a página local: o consentimento continua sendo o botão da tela de Notificações.
  contents.session.setPermissionRequestHandler((_sender, permission, allow, details) =>
    allow(permission === 'notifications' && details.isMainFrame && Boolean(local(details.requestingUrl))));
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
    // A página nunca chama as rotas do Bridge; quem as usa é o processo do Bridge.
    if (!local(details.url) || new URL(details.url).pathname.startsWith('/api/bridge/')) return done({ cancel: true });
    done({ requestHeaders: { ...details.requestHeaders, 'X-TalkByte-Desktop': connection.key } });
  });
  startBridge();
  bridge.connect(connection, existsSync(join(bridgeHome(), 'device.json')));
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
  // A sessão padrão pode já existir quando o evento é registrado: aplica também nela, antes de abrir qualquer janela.
  app.whenReady().then(() => noThirdParty(session.defaultSession)).then(start).catch(error => recover(error instanceof StartupFailure ? error.message : 'screen'));
}
