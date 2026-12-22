// Única ponte entre a página e o processo principal. Só funções fixas; o processo principal confere quem pediu e o formato.
const { contextBridge, ipcRenderer } = require('electron');

const ask = (action, value) => ipcRenderer.invoke('talkbyte:bridge', value === undefined ? { action } : { action, value });

contextBridge.exposeInMainWorld('talkbyteDesktop', Object.freeze({
  status: () => ask('status'),
  link: code => ask('link', String(code)),
  unlink: () => ask('unlink'),
  setModel: model => ask('model', String(model)),
  setEnabled: enabled => ask('enabled', Boolean(enabled)),
  noticeConsent: () => ask('consent'),
  setNoticeConsent: account => ask('set-consent', String(account))
}));
