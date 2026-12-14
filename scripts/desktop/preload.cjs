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
contextBridge.exposeInMainWorld('talkbyte', Object.freeze({
  folders: Object.freeze({
    list: () => ipcRenderer.invoke('talkbyte:folders', { action: 'list' }),
    pick: () => ipcRenderer.invoke('talkbyte:folders', { action: 'pick' }),
    remove: id => ipcRenderer.invoke('talkbyte:folders', { action: 'remove', id: String(id) })
  }),
  music: Object.freeze({
    providers: () => ipcRenderer.invoke('talkbyte:music', { action: 'providers' }),
    status: provider => ipcRenderer.invoke('talkbyte:music', { action: 'status', provider: String(provider) }),
    open: provider => ipcRenderer.invoke('talkbyte:music', { action: 'open', provider: String(provider) }),
    control: (provider, action) => ipcRenderer.invoke('talkbyte:music', { action: 'control', provider: String(provider), control: String(action) })
  })
}));
