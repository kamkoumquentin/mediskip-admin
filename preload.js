// Pont minimal entre la page et le processus principal : 4 fonctions, rien d'autre.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  config: () => ipcRenderer.invoke('config'),
  secure: {
    get: (k) => ipcRenderer.invoke('secure:get', k),
    set: (k, v) => ipcRenderer.invoke('secure:set', k, v),
    remove: (k) => ipcRenderer.invoke('secure:remove', k),
  },
});
