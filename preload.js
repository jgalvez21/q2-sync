const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('q2', {
  init: () => ipcRenderer.invoke('init'),
  saveSettings: s => ipcRenderer.invoke('save-settings', s),
  drives: all => ipcRenderer.invoke('drives', all),
  pickFolder: current => ipcRenderer.invoke('pick-folder', current),
  preview: opts => ipcRenderer.invoke('preview', opts),
  sync: opts => ipcRenderer.invoke('sync', opts),
  copyReport: text => ipcRenderer.invoke('copy-report', text),
  cancel: letter => ipcRenderer.invoke('cancel', letter),
  eject: letter => ipcRenderer.invoke('eject', letter),
  openPath: p => ipcRenderer.invoke('open-path', p),
  ytmStatus: letter => ipcRenderer.invoke('ytm-status', letter),
  ytmUpdate: (letter, force) => ipcRenderer.invoke('ytm-update', letter, force),
  ytmFix: letter => ipcRenderer.invoke('ytm-fix', letter),
  ytmSignIn: letter => ipcRenderer.invoke('ytm-signin', letter),
  ytmInstall: letter => ipcRenderer.invoke('ytm-install', letter),
  fwStatus: letter => ipcRenderer.invoke('fw-status', letter),
  fwInstall: letter => ipcRenderer.invoke('fw-install', letter),
  fwNotes: () => ipcRenderer.invoke('fw-notes'),
  storeCatalogue: force => ipcRenderer.invoke('store-catalogue', force),
  storeState: (letter, check) => ipcRenderer.invoke('store-state', letter, check),
  storeInstall: (letter, key) => ipcRenderer.invoke('store-install', letter, key),
  storeRemove: (letter, key) => ipcRenderer.invoke('store-remove', letter, key),
  storePicture: key => ipcRenderer.invoke('store-picture', key),
  storeSource: key => ipcRenderer.invoke('store-source', key),
  mount: letter => ipcRenderer.invoke('mount', letter),
  setKind: (letter, kind) => ipcRenderer.invoke('set-kind', letter, kind),
  getAac: letter => ipcRenderer.invoke('get-aac', letter),
  setAac: (letter, on) => ipcRenderer.invoke('set-aac', letter, on),
  forgetAnswers: letter => ipcRenderer.invoke('forget-answers', letter),
  windowButton: action => ipcRenderer.invoke('window-button', action),
  answer: n => ipcRenderer.send('answer', n),
  on: (channel, fn) => {
    if (!['progress', 'status', 'drives-changed', 'ask', 'maximized'].includes(channel)) return;
    ipcRenderer.on(channel, (_e, data) => fn(data));
  },
});
