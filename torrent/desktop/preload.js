// Bridge between the download screen and the engine in main.js (see ../web/engine.js).
'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const call = (name, ...args) => ipcRenderer.invoke('t:' + name, ...args);
contextBridge.exposeInMainWorld('TDesktop', {
  list: () => call('list'),
  addLink: text => call('addLink', text),
  addTorrent: b64 => call('addTorrent', b64),
  pause: id => call('pause', id),
  resume: id => call('resume', id),
  remove: (id, files) => call('remove', id, !!files),
  skip: (id, idx) => call('skip', id, idx),
  unskip: (id, i) => call('unskip', id, i),
  open: (id, i) => call('open', id, i == null ? -1 : i),
  info: () => call('info'),
});
ipcRenderer.on('added', (_e, ok, text) => { window.dispatchEvent(new CustomEvent('op-added', { detail: { ok, text } })); });
