// Sandboxed preload. Exposes two calls only: report an opaque notice id and receive the click.
const { contextBridge, ipcRenderer } = require('electron');

let openNotices;
ipcRenderer.on('talkbyte:open-notices', () => {
  if (openNotices) openNotices();
  else window.location.assign('/notices');
});
contextBridge.exposeInMainWorld('talkbyteDesktop', Object.freeze({
  notify: id => ipcRenderer.send('talkbyte:notice', String(id)),
  onOpen: callback => { if (typeof callback === 'function') openNotices = callback; }
}));
