const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('sprDesktop', { badge: n => ipcRenderer.send('badge', n), notify: (t, b) => ipcRenderer.send('notify', t, b) })
