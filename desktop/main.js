// SPR Workspace desktop shell: tray icon, close-to-tray, unread badge, start with Windows.
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, nativeImage, session, dialog } = require('electron')
const fs = require('fs'), path = require('path')
const { autoUpdater } = require('electron-updater')

const DEFAULT_URL = 'https://chat.sprindia.com'   // works on the office network and from anywhere; HTTPS enables camera and mic
const LAN_URL = 'http://192.168.1.40:8006'          // fallback if the domain cannot be reached
const cfgFile = () => path.join(app.getPath('userData'), 'config.json')
const readCfg = () => { try { return JSON.parse(fs.readFileSync(cfgFile(), 'utf8')) } catch { return {} } }
const writeCfg = c => fs.writeFileSync(cfgFile(), JSON.stringify(c, null, 2))
const serverUrl = () => process.env.SPR_URL || readCfg().url || DEFAULT_URL

let win, tray, quitting = false
if (!app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', () => show())

function show() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus() }

function create() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 420, minHeight: 600, backgroundColor: '#5b1a3a', autoHideMenuBar: true,
    icon: path.join(__dirname, 'tray.png'), title: 'SPR Workspace',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true }
  })
  win.loadURL(serverUrl())
  win.webContents.setWindowOpenHandler(({ url }) => { require('electron').shell.openExternal(url); return { action: 'deny' } })
  win.webContents.on('did-fail-load', (_e, code, _d, url, isMain) => {
    if (isMain === false || code === -3) return
    if (!process.env.SPR_URL && !readCfg().url && url.startsWith(DEFAULT_URL)) { win.loadURL(LAN_URL); return }
    win.loadURL('data:text/html,' + encodeURIComponent(`<body style="font-family:Segoe UI;background:#5b1a3a;color:#fff;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>Cannot reach SPR Workspace</h2><p>${serverUrl()}</p><p>Check your network or VPN, then retry.</p><button onclick="location.href='${serverUrl()}'" style="padding:10px 22px;border-radius:8px;border:0;background:#c9a227;font-size:15px">Retry</button></div></body>`))
  })
  // Camera, microphone and screen sharing for meetings
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(['media', 'notifications', 'display-capture', 'fullscreen'].includes(perm)))
  win.on('close', e => { if (!quitting) { e.preventDefault(); win.hide() } })
}

function menu() {
  const login = app.getLoginItemSettings().openAtLogin
  return Menu.buildFromTemplate([
    { label: 'Open SPR Workspace', click: show },
    { type: 'separator' },
    { label: 'Start with Windows', type: 'checkbox', checked: login, click: i => app.setLoginItemSettings({ openAtLogin: i.checked, args: ['--hidden'] }) },
    { label: `Check for updates (v${app.getVersion()})`, click: () => checkUpdate(true) },
    { label: 'Server address...', click: () => { show(); win.loadURL(serverUrl()) } },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit() } }
  ])
}

// Auto-update: the app fetches new versions from the SPR Workspace server itself (no manual reinstall).
let manual = false
function checkUpdate(byUser) {
  manual = !!byUser
  if (!app.isPackaged) { if (byUser) dialog.showMessageBox({ message: 'Updates work in the installed app only.' }); return }
  autoUpdater.setFeedURL({ provider: 'generic', url: serverUrl().replace(/\/$/, '') + '/updates' })
  autoUpdater.checkForUpdates().catch(() => { if (byUser) dialog.showMessageBox({ message: 'Could not reach the update server.' }) })
}
autoUpdater.autoDownload = false
autoUpdater.autoInstallOnAppQuit = true
let prompting = false, downloading = false
autoUpdater.on('update-not-available', () => { if (manual) dialog.showMessageBox({ message: `You have the latest version (v${app.getVersion()}).` }) })
// 1. New version found: pop up inside the app and let the user choose.
autoUpdater.on('update-available', info => {
  if (prompting || downloading) return; prompting = true
  show()
  new Notification({ title: 'SPR Workspace update available', body: `Version ${info.version} is ready to install.` }).on('click', show).show()
  dialog.showMessageBox(win, { type: 'info', buttons: ['Update now', 'Later'], defaultId: 0, cancelId: 1, title: 'Update available',
    message: `SPR Workspace ${info.version} is available`, detail: `You have v${app.getVersion()}. Click "Update now" to download and install it. The app restarts by itself when done.` })
    .then(r => { prompting = false; if (r.response === 0) { downloading = true; if (win) win.setProgressBar(2); autoUpdater.downloadUpdate().catch(() => { downloading = false; if (win) win.setProgressBar(-1); dialog.showMessageBox({ message: 'Update download failed. Try again from the tray menu.' }) }) } })
})
// 2. Show progress on the taskbar and window title.
autoUpdater.on('download-progress', p => { if (win) { win.setProgressBar(p.percent / 100); win.setTitle(`SPR Workspace - updating ${Math.round(p.percent)}%`) } })
// 3. Downloaded: install and relaunch immediately.
autoUpdater.on('update-downloaded', () => { if (win) win.setProgressBar(-1); quitting = true; setImmediate(() => autoUpdater.quitAndInstall(false, true)) })

app.whenReady().then(() => {
  create()
  setTimeout(() => checkUpdate(false), 10000); setInterval(() => checkUpdate(false), 30 * 60 * 1000)
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'tray.png')).resize({ width: 16, height: 16 }))
  tray.setToolTip('SPR Workspace'); tray.setContextMenu(menu()); tray.on('click', show)
  if (process.argv.includes('--hidden')) win.hide()
  if (process.platform === 'win32') app.setAppUserModelId('com.spr.workspace')
})

ipcMain.on('badge', (_e, n) => { tray && tray.setToolTip(n > 0 ? `SPR Workspace (${n} unread)` : 'SPR Workspace'); if (win) win.setOverlayIcon && n === 0 && win.setOverlayIcon(null, '') })
// Teams-style popups (own always-on-top window): incoming calls ring with Accept / Decline, messages allow an inline reply.
let toastWin = null, toastReady = false, toastQueue = []
function ensureToast() {
  if (toastWin && !toastWin.isDestroyed()) return
  toastReady = false
  toastWin = new BrowserWindow({ width: 392, height: 120, show: false, frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, resizable: false,
    hasShadow: false, focusable: true, webPreferences: { preload: path.join(__dirname, 'toast-preload.js'), contextIsolation: true, sandbox: true, autoplayPolicy: 'no-user-gesture-required' } })
  toastWin.setAlwaysOnTop(true, 'screen-saver')
  toastWin.loadFile(path.join(__dirname, 'toast.html'))
  toastWin.webContents.once('did-finish-load', () => { toastReady = true; toastQueue.splice(0).forEach(i => toastWin.webContents.send('toast:add', i)) })
  toastWin.on('closed', () => { toastWin = null })
}
function pushToast(i) {
  ensureToast()
  if (toastReady) toastWin.webContents.send('toast:add', i); else toastQueue.push(i)
}
function placeToast(h) {
  if (!toastWin || toastWin.isDestroyed()) return
  const wa = require('electron').screen.getPrimaryDisplay().workArea, H = Math.min(Math.max(h, 60), wa.height - 20)
  toastWin.setBounds({ x: wa.x + wa.width - 392, y: wa.y + wa.height - H, width: 392, height: H })
  if (!toastWin.isVisible()) toastWin.showInactive()
}
ipcMain.on('toast:size', (_e, h) => placeToast(Math.ceil(h)))
ipcMain.on('toast:empty', () => { if (toastWin && !toastWin.isDestroyed()) toastWin.hide() })
ipcMain.on('toast:act', (_e, a) => {
  const go = p => { show(); if (win && p) win.webContents.send('open', String(p)) }
  if (a.action === 'accept' || a.action === 'open') go(a.path)
  else if (a.action === 'accept-audio') go(String(a.path).split('?')[0] + '?audio=1')
  else if (a.action === 'reply' && win && a.chat_id && a.text) win.webContents.send('reply', Number(a.chat_id), String(a.text).slice(0, 4000))
})
ipcMain.on('notify', (_e, title, body, route, chatId) => {
  if (win && win.isVisible() && win.isFocused()) return
  pushToast({ id: 'm' + Date.now() + Math.random(), kind: 'msg', title: String(title).slice(0, 80), body: String(body).slice(0, 200), path: route, chat_id: chatId })
})
const seenCalls = new Set()
ipcMain.on('ring', (_e, id, who, title, route, audio) => {
  if (seenCalls.has(id)) return; seenCalls.add(id)
  pushToast({ id: 'c' + id, kind: 'call', who: String(who).slice(0, 60), body: String(title).slice(0, 120), path: route, audio: !!audio })
  if (win && !win.isVisible()) win.flashFrame(true)
})
app.on('before-quit', () => { quitting = true })
