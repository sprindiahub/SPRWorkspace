const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('toast', {
  onAdd: f => ipcRenderer.on('toast:add', (_e, i) => f(i)), onDrop: f => ipcRenderer.on('toast:drop', (_e, id) => f(id)),
  onSent: f => ipcRenderer.on('toast:sent', (_e, id, ok) => f(id, ok)),
  act: a => ipcRenderer.send('toast:act', a), size: h => ipcRenderer.send('toast:size', h), empty: () => ipcRenderer.send('toast:empty')
})
