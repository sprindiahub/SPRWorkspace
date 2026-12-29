const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('sprDesktop', { badge: n => ipcRenderer.send('badge', n), notify: (t, b, path) => ipcRenderer.send('notify', t, b, path), ring: (id, who, title, path) => ipcRenderer.send('ring', id, who, title, path), onOpen: f => ipcRenderer.on('open', (_e, p) => f(p)) })
