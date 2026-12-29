import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Notification, session, shell, utilityProcess } from 'electron';
import { confirmationDocument, confirmationStyle, createBridgeSupervisor, decisionUrl, parseAction, parseSettings, trustedSender }
  from './dist/apps/web/src/desktop-bridge.js';
import { launchBackend, runBackupTask, bounded, StartupFailure } from './dist/apps/web/src/desktop-host.js';
import { backupDate, parseBackupAction, restoreConfirmation, restoreSummary, restoreWarning }
  from './dist/apps/web/src/desktop-backup.js';
import { allowPermission, callWindowUrl } from './dist/apps/web/src/desktop-call.js';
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
  backup: 'Não foi possível guardar a cópia de segurança antes de atualizar o banco. Nada foi alterado. Libere espaço em disco e tente de novo.',
  screen: 'A interface não respondeu. Feche o aplicativo e confira a integridade da instalação.',
  lost: 'O servidor local parou. Confira o histórico antes de repetir o último envio.'
};
let backend;
let bridge;
let window;
let connection;
let quitting = false;
let recovering = false;
const callContents = new Set();
// Fechar ou esconder a janela principal também sai da ligação (a janela da ligação não fica para trás).
function closeCalls() {
  for (const other of BrowserWindow.getAllWindows()) if (callContents.has(other.webContents)) other.destroy();
}

async function shutdown(restart = false) {
  if (quitting) return;
  quitting = true;
  closeCalls();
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
  closeCalls();
  if (window && !window.isDestroyed()) window.hide();
  // Só quando o banco não abre: oferece o backup mais recente que confere.
  const latest = code === 'unavailable'
    ? await bounded(runBackupTask(app.getPath('appData'), 'latest'), 60000, 'slow').catch(() => undefined) : undefined;
  const buttons = ['Fechar', 'Reiniciar aplicativo'];
  if (latest) buttons.push('Restaurar backup de ' + backupDate(latest.createdAt));
  const result = await dialog.showMessageBox({
    type: 'warning', title, message: advice[code] ?? advice.screen,
    detail: title + ' · TB-' + code.toUpperCase() + '\nNão apague o perfil. Nenhuma operação será reenviada.',
    buttons, defaultId: 0, cancelId: 0
  });
  if (latest && result.response === 2) {
    const sure = await dialog.showMessageBox({
      type: 'warning', title, message: 'Restaurar o backup de ' + backupDate(latest.createdAt) + '?', detail: restoreWarning,
      buttons: ['Cancelar', 'Restaurar e reabrir'], defaultId: 0, cancelId: 0
    });
    if (sure.response === 1) return restore(latest.id);
  }
  await shutdown(result.response === 1);
}

// Fecha o Bridge e o servidor em ordem, troca o banco num worker à parte e reabre o aplicativo.
async function restore(id) {
  quitting = true;
  closeCalls();
  if (window && !window.isDestroyed()) window.hide();
  await bridge?.close().catch(() => {});
  let message;
  try {
    if (backend) await bounded(backend.close(), 60000, 'slow');
    const done = await runBackupTask(app.getPath('appData'), 'restore', id);
    message = { type: 'info', title, message: 'Backup restaurado.', detail: restoreSummary(done) };
  } catch (error) {
    message = { type: 'error', title, message: 'A restauração não foi concluída.',
      detail: error instanceof StartupFailure ? 'O banco não fechou a tempo. Nada foi alterado.' : error.message };
  }
  await dialog.showMessageBox({ ...message, buttons: ['Reabrir o TalkByte'] });
  app.relaunch();
  app.exit();
}

const backupFolder = () => join(app.getPath('appData'), 'TalkByte', 'backups');

function startBackupBridge() {
  let asking = false;
  ipcMain.handle('talkbyte:backup', async (event, payload) => {
    const frame = event.senderFrame;
    const request = parseBackupAction(payload);
    if (!request || event.sender !== window?.webContents || !trustedSender(frame?.url, connection?.origin, frame?.parent === null)) {
      throw new Error('Pedido recusado.');
    }
    try {
      if (request.action === 'status') return { overview: await backend.request('backup-status') };
      if (request.action === 'create') return { overview: await backend.request('backup-create') };
      if (request.action === 'open') {
        mkdirSync(backupFolder(), { recursive: true, mode: 0o700 });
        return { error: await shell.openPath(backupFolder()) ? 'Não foi possível abrir a pasta.' : '' };
      }
      if (asking) return { error: 'Há uma confirmação aberta.' };
      asking = true;
      try {
        const plan = await runBackupTask(app.getPath('appData'), 'preview', request.value);
        if (!await confirm(restoreConfirmation(plan.createdAt, plan.keyWarning), new AbortController().signal)) return { error: 'Nada mudou.' };
        void restore(request.value);
        return {};
      } finally {
        asking = false;
      }
    } catch (error) {
      return { error: error.message };
    }
  });
  // Aviso discreto, uma vez por abertura, depois de dar tempo ao primeiro backup do dia.
  setTimeout(async () => {
    const overview = await backend.request('backup-status').catch(() => undefined);
    if (!overview || (!overview.failed && !overview.stale) || !Notification.isSupported()) return;
    new Notification({ title: 'TalkByte', body: 'O backup deste computador falhou ou tem mais de 7 dias. Veja em Configurações.' }).show();
  }, 90000).unref?.();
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
      parent: window, modal: true, show: false, width: 660, height: request.height ?? (request.text === undefined ? 320 : 600), useContentSize: true,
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
  // Única janela extra: a da ligação de voz, da própria origem, com as mesmas preferências seguras e sem preload.
  contents.setWindowOpenHandler(({ url }) => callWindowUrl(url, connection?.origin) ? {
    action: 'allow',
    overrideBrowserWindowOptions: {
      title, width: 520, height: 720, minWidth: 360, minHeight: 480, backgroundColor: '#09090B', autoHideMenuBar: true,
      webPreferences: { ...webPreferences, partition: 'talkbyte-preview', preload: undefined }
    }
  } : { action: 'deny' });
  contents.on('did-create-window', child => {
    const inner = child.webContents;
    callContents.add(inner);
    child.setMenu(null);
    inner.setWindowOpenHandler(() => ({ action: 'deny' }));
    const stay = (event, url) => { if (!callWindowUrl(url, connection?.origin)) event.preventDefault(); };
    inner.on('will-navigate', stay);
    inner.on('will-redirect', stay);
    child.once('closed', () => callContents.delete(inner));
  });
  // Fechar a janela principal também sai da ligação.
  window.on('closed', closeCalls);
  contents.on('will-navigate', (event, url) => { if (!local(url)) event.preventDefault(); });
  contents.on('render-process-gone', () => void recover('screen'));
  window.on('page-title-updated', (event, name) => {
    event.preventDefault();
    window.setTitle(name.replace(/ · TalkByte$/, '') + ' · ' + title);
  });
  // Notificações para a página local (o consentimento continua sendo o botão da tela) e microfone só para a janela da ligação.
  contents.session.setPermissionRequestHandler((sender, permission, allow, details) =>
    allow(allowPermission({
      permission, callWindow: callContents.has(sender), mainFrame: details.isMainFrame, requestingUrl: details.requestingUrl,
      mediaTypes: details.mediaTypes
    }, connection?.origin)));
  // O "check" (ex.: nomes dos microfones) só muda para mídia; as demais consultas seguem o padrão do Electron.
  contents.session.setPermissionCheckHandler((sender, permission, _requestingOrigin, details) => permission !== 'media' || allowPermission({
    permission, callWindow: callContents.has(sender), mainFrame: details.isMainFrame, requestingUrl: details.requestingUrl,
    mediaTypes: details.mediaType ? [details.mediaType] : []
  }, connection?.origin));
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
  // Antes de atualizar o banco há uma cópia: num banco grande isso pode passar dos 45 s, e matar no meio não ajuda.
  connection = await bounded(backend.ready, 45000, 'startup').catch(error => {
    if (error.message !== 'startup' || !backend.upgrading()) throw error;
    return bounded(backend.ready, 600000, 'startup');
  });
  if (quitting || recovering) return;
  contents.session.webRequest.onBeforeSendHeaders((details, done) => {
    // A página nunca chama as rotas do Bridge; quem as usa é o processo do Bridge.
    if (!local(details.url) || new URL(details.url).pathname.startsWith('/api/bridge/')) return done({ cancel: true });
    done({ requestHeaders: { ...details.requestHeaders, 'X-TalkByte-Desktop': connection.key } });
  });
  startBackupBridge();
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
