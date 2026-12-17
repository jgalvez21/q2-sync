const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('q2', {
  init: () => ipcRenderer.invoke('init'),
  saveSettings: s => ipcRenderer.invoke('save-settings', s),
  drives: all => ipcRenderer.invoke('drives', all),
  pickFolder: current => ipcRenderer.invoke('pick-folder', current),
  preview: opts => ipcRenderer.invoke('preview', opts),
  sync: opts => ipcRenderer.invoke('sync', opts),
  cancel: () => ipcRenderer.invoke('cancel'),
  eject: letter => ipcRenderer.invoke('eject', letter),
  openPath: p => ipcRenderer.invoke('open-path', p),
  ytmStatus: letter => ipcRenderer.invoke('ytm-status', letter),
  ytmUpdate: (letter, force) => ipcRenderer.invoke('ytm-update', letter, force),
  ytmFix: letter => ipcRenderer.invoke('ytm-fix', letter),
  on: (channel, fn) => {
    if (!['progress', 'status', 'drives-changed'].includes(channel)) return;
    ipcRenderer.on(channel, (_e, data) => fn(data));
  },
});
