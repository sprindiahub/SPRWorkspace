// SPR Workspace desktop shell: tray icon, close-to-tray, unread badge, start with Windows.
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, nativeImage, session, dialog, safeStorage, net, desktopCapturer, screen } = require('electron')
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
app.on('second-instance', (_e, argv) => { if (!(argv || []).includes('--hidden')) show() })   // the watchdog relaunches with --hidden: do nothing if already running

function show() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus() }

// Reopen where the person left the window, unless that monitor is gone.
function savedBounds() {
  const b = readCfg().bounds
  if (!b || !(b.width >= 420) || !(b.height >= 600)) return { width: 1280, height: 820 }
  const on = screen.getAllDisplays().some(d => { const a = d.workArea; return b.x < a.x + a.width - 80 && b.x + b.width > a.x + 80 && b.y >= a.y - 10 && b.y < a.y + a.height - 80 })
  return on ? { x: b.x, y: b.y, width: b.width, height: b.height } : { width: Math.min(b.width, 1280), height: Math.min(b.height, 820) }
}
let boundsT = null
const keepBounds = () => { clearTimeout(boundsT); boundsT = setTimeout(() => { if (!win || win.isDestroyed() || win.isMinimized()) return; const c = readCfg(); c.bounds = win.getNormalBounds(); c.maximized = win.isMaximized(); writeCfg(c) }, 600) }

function create() {
  win = new BrowserWindow({
    ...savedBounds(), minWidth: 420, minHeight: 600, backgroundColor: '#1b1b1d', show: false,
    icon: path.join(__dirname, 'tray.png'), title: 'SPR Workspace',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false }
  })
  win.setMenuBarVisibility(false)   // keeps zoom, reload and edit keys working without Alt opening a menu (Alt+1 to 6 switches section)
  if (readCfg().maximized && !process.argv.includes('--hidden')) win.maximize()
  for (const e of ['resize', 'move', 'maximize', 'unmaximize']) win.on(e, keepBounds)
  win.loadURL(serverUrl())
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^(https?|mailto|tel):/i.test(url)) require('electron').shell.openExternal(url); return { action: 'deny' } })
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
  const login = app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin
  return Menu.buildFromTemplate([
    { label: 'Open SPR Workspace', click: show },
    { type: 'separator' },
    { label: 'Start with Windows (keeps call and message alerts on)', type: 'checkbox', checked: login, click: i => { app.setLoginItemSettings({ openAtLogin: i.checked, args: ['--hidden'] }); watchdog(i.checked) } },
    { label: `Check for updates (v${app.getVersion()})`, click: () => { show(); checkUpdate(true) } },
    { label: 'Reload', click: () => { show(); win.loadURL(serverUrl()) } },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit() } }
  ])
}

// Auto-update: the app fetches new versions from the SPR Workspace server itself (no manual reinstall).
let manual = false
function checkUpdate(byUser) {
  manual = !!byUser
  if (!app.isPackaged) { setUpd({ state: 'error' }); return }
  autoUpdater.setFeedURL({ provider: 'generic', url: serverUrl().replace(/\/$/, '') + '/updates' })
  autoUpdater.checkForUpdates().catch(() => { if (upd.state === 'checking') setUpd({ state: 'error' }) })
}
autoUpdater.autoDownload = false
autoUpdater.autoInstallOnAppQuit = true
// Update state lives in the app window (Updates button): no pop-up dialogs. The renderer asks, we answer and push changes.
let upd = { state: 'idle', version: '', percent: 0, current: app.getVersion() }
const setUpd = o => { upd = Object.assign({}, upd, o); try { win && !win.isDestroyed() && win.webContents.send('upd', upd) } catch {} }
autoUpdater.on('checking-for-update', () => { if (manual || upd.state !== 'available') setUpd({ state: 'checking' }) })   // a background check must not hide the Update now card
autoUpdater.on('update-not-available', () => setUpd({ state: 'latest' }))
let told = ''
autoUpdater.on('update-available', info => {
  setUpd({ state: 'available', version: info.version })
  if (told === info.version || !win || (win.isVisible() && win.isFocused()) || !Notification.isSupported()) return
  told = info.version   // once per version; the window itself shows the same message with an Update now button
  const n = new Notification({ title: 'SPR Workspace update', body: `Version ${info.version} is ready. Open the app to update.`, icon: path.join(__dirname, 'tray.png'), silent: true })
  n.on('click', show); n.show()
})
autoUpdater.on('download-progress', p => { setUpd({ state: 'downloading', percent: Math.round(p.percent) }); if (win) win.setProgressBar(p.percent / 100) })
autoUpdater.on('error', () => { if (upd.state === 'checking' || upd.state === 'downloading') setUpd({ state: 'error' }) })
autoUpdater.on('update-downloaded', () => { if (win) win.setProgressBar(-1); setUpd({ state: 'installing' }); quitting = true; setTimeout(() => autoUpdater.quitAndInstall(false, true), 800) })
// Screen sharing: the page shows its own picker (screens + windows), then asks for the chosen source.
let pendingShare = null
ipcMain.handle('screen:sources', async () => {
  const primary = screen.getPrimaryDisplay().id, disp = screen.getAllDisplays()
  const src = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 360, height: 210 }, fetchWindowIcons: false })
  let n = 0
  return src.map(x => {
    const isScreen = x.id.startsWith('screen:'), d = disp.find(k => String(k.id) === String(x.display_id))
    const label = isScreen ? `Screen ${++n}${d ? ` (${d.size.width}×${d.size.height}${d.id === primary ? ', main' : ''})` : ''}` : x.name
    return { id: x.id, name: label, screen: isScreen, thumb: x.thumbnail.isEmpty() ? '' : x.thumbnail.toDataURL() }
  }).sort((a, b) => (b.screen - a.screen) || a.name.localeCompare(b.name, undefined, { numeric: true }))
})
ipcMain.handle('screen:pick', (_e, id, audio) => { pendingShare = { id, audio: !!audio }; setTimeout(() => { pendingShare = null }, 15000); return true })
const installShareHandler = () => session.defaultSession.setDisplayMediaRequestHandler((_req, cb) => {
  const p = pendingShare; pendingShare = null
  if (!p) return cb({})
  desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } }).then(list => {
    const v = list.find(x => x.id === p.id)
    if (!v) return cb({})
    cb(p.audio ? { video: v, audio: 'loopback' } : { video: v })
  }).catch(() => cb({}))
})

ipcMain.handle('upd:get', () => upd)
ipcMain.handle('upd:check', () => { checkUpdate(true); return upd })
ipcMain.handle('upd:install', () => { if (upd.state === 'available') { setUpd({ state: 'downloading', percent: 0 }); autoUpdater.downloadUpdate().catch(() => setUpd({ state: 'error' })) } return upd })

// Chromium's camera service can crash, and the one that replaces it then lists no cameras until it is started once more
const CAM_SERVICE = 'video_capture.mojom.VideoCaptureService'
ipcMain.handle('cam:reset', () => {
  const m = app.getAppMetrics().find(x => x.serviceName === CAM_SERVICE)
  try { if (m) process.kill(m.pid) } catch { return false }
  return !!m
})
app.on('child-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') console.log('process gone', d.serviceName || d.type, d.reason, d.exitCode) })

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
// Calls must carry on while the window is minimised, covered or hidden. Chromium and Windows otherwise slow such a window
// right down: voice stops, then plays back fast when the window is opened, and a shared screen freezes for the others.
for (const k of ['disable-renderer-backgrounding', 'disable-background-timer-throttling', 'disable-backgrounding-occluded-windows']) app.commandLine.appendSwitch(k)
// MediaFoundationD3D11VideoCapture: the camera service crashes inside Intel's graphics driver (igd10um64xe.dll) when it uses the GPU
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,UseEcoQoSForBackgroundProcess,MediaFoundationD3D11VideoCapture')
// Windows 11 also moves a minimised app to the slow processor cores, and the watchdog task starts us below normal priority.
// On a busy PC either one starves a call, so ask for normal treatment for every process of ours (see native/fullspeed.cs).
try { require('os').setPriority(0) } catch {}
const fastPids = new Set()
function fullSpeed() {
  const all = app.getAppMetrics().map(m => m.pid), fresh = all.filter(p => !fastPids.has(p))
  for (const p of fastPids) if (!all.includes(p)) fastPids.delete(p)
  if (!fresh.length) return
  fresh.forEach(p => fastPids.add(p))
  require('child_process').execFile(path.join(process.resourcesPath, 'fullspeed.exe'), fresh.map(String), { windowsHide: true, timeout: 15000 }, e => { if (e) console.log('full speed not set', e.code) })
}
if (process.platform === 'win32' && app.isPackaged) app.whenReady().then(() => { fullSpeed(); setInterval(fullSpeed, 2000) })

app.whenReady().then(() => {
  installShareHandler()
  create()
  let lastChk = Date.now(); win && win.on('focus', () => { if (Date.now() - lastChk > 5 * 60 * 1000 && upd.state !== 'downloading') { lastChk = Date.now(); checkUpdate(false) } })
  setTimeout(() => checkUpdate(false), 10000); setInterval(() => { if (upd.state !== 'downloading' && upd.state !== 'installing') checkUpdate(false) }, 10 * 60 * 1000)
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'tray.png')).resize({ width: 16, height: 16 }))
  tray.setToolTip('SPR Workspace'); tray.setContextMenu(menu()); tray.on('click', show)
  if (!process.argv.includes('--hidden')) show()
  if (process.platform === 'win32') app.setAppUserModelId('com.spr.workspace')
  if (!process.env.SPR_URL) firstRun()
  startPoller(); setInterval(freshen, FRESH_MS); win.on('hide', freshen)
})

// ---- New server release: the screens come from the server, so a window left open for days would keep the old ones.
// Reload it when nobody is using it: not focused, not in a call, nothing half-typed and no dialog open.
const FRESH_MS = Number(process.env.SPR_FRESH_MS) || 5 * 60 * 1000
let checking = false
async function freshen() {
  if (checking || !win || win.isDestroyed() || (win.isVisible() && win.isFocused())) return
  checking = true
  try {
    const u = new URL(win.webContents.getURL())
    if (!/^https?:$/.test(u.protocol) || u.pathname.startsWith('/meet/')) return
    const html = await (await net.fetch(u.origin + '/', { cache: 'no-store' })).text()
    const now = (html.match(/assets\/index-[\w-]+\.js/) || [])[0]
    if (!now) return
    const old = await win.webContents.executeJavaScript(`(() => {
      const busy = location.pathname.startsWith('/meet/') || document.querySelector('.room,.modal-bg') || [...document.querySelectorAll('textarea,input:not([type=checkbox]):not([type=radio])')].some(i => i.value && i.type !== 'hidden')
      const s = document.querySelector('script[src*="assets/index-"]'); return busy || !s ? '' : s.src })()`)
    if (old && !old.endsWith(now) && !(win.isVisible() && win.isFocused())) win.webContents.reloadIgnoringCache()
  } catch {} finally { checking = false }
}

// ---- Always-on: start with Windows (on by default), watchdog restart, crash recovery -------------------------------
function watchdog(on) {
  if (process.platform !== 'win32' || !app.isPackaged) return
  const { execFile } = require('child_process')
  if (on) execFile('schtasks', ['/Create', '/F', '/SC', 'MINUTE', '/MO', '5', '/TN', 'SPRWorkspaceWatchdog', '/TR', `"${process.execPath}" --hidden`], () => {})
  else execFile('schtasks', ['/Delete', '/F', '/TN', 'SPRWorkspaceWatchdog'], () => {})
}
function firstRun() {
  const c = readCfg()
  if (!c.autostartSet) { app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] }); c.autostartSet = true; writeCfg(c) }
  if (app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin) watchdog(true)      // re-assert every start so an update never loses it
  tray && tray.setContextMenu(menu())
}
process.on('uncaughtException', () => { try { app.relaunch({ args: ['--hidden'] }) } catch {} ; quitting = true; app.exit(1) })
app.on('render-process-gone', (_e, wc) => { if (win && wc === win.webContents) win.reload() })

// ---- Background alerts: the main process polls the server itself, so calls and messages arrive even if the window never opened
const tokFile = () => path.join(app.getPath('userData'), 'session.bin')
let token = null, feed = { msg: -1, note: -1, call: -1 }, base = null, ringing = new Set(), lastPoll = 0
function loadToken() { try { const b = fs.readFileSync(tokFile()); token = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(b) : b.toString('utf8') } catch { token = null } }
function saveToken(t) {
  if (!t || !token) { feed = { msg: -1, note: -1, call: -1 }; ringing.clear() }      // a renewed token keeps its place, so no call or message is skipped
  token = t || null
  try { if (!t) fs.rmSync(tokFile(), { force: true }); else fs.writeFileSync(tokFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(t) : Buffer.from(t)) } catch {}
}
ipcMain.on('auth', (_e, t) => { if (t !== token) saveToken(t) })
// Only our own server's pages may ask for the saved sign-in
ipcMain.handle('token', e => {
  try { const o = new URL(e.senderFrame.url).origin; return [serverUrl(), LAN_URL].some(u => new URL(u).origin === o) ? token : null } catch { return null }
})
ipcMain.on('prefs', (_e, p) => { const c = readCfg(); c.ringtone = String(p && p.ringtone || 'classic'); c.msgSound = p && p.msgSound === false ? false : true; writeCfg(c) })
async function api(pathname, opt = {}) {
  const urls = base ? [base] : [serverUrl().replace(/\/$/, ''), LAN_URL]
  let err
  for (const u of urls) {
    try {
      const r = await net.fetch(u + '/api' + pathname, { ...opt, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } })
      base = u
      if (r.status === 401) { saveToken(null); return null }
      return r.ok ? await r.json() : null
    } catch (e) { err = e; base = null }
  }
  return null
}
const toneOf = () => readCfg().ringtone || 'classic'
async function tick() {
  if (!token) return
  const r = await api(`/notify/feed?msg=${feed.msg}&note=${feed.note}&call=${feed.call}`)
  if (!r) return
  const first = feed.msg < 0
  feed = { msg: r.msg, note: r.note, call: r.call }
  const here = win && win.isVisible() && win.isFocused()
  const cfg = readCfg()
  if (!first) {
    r.items.forEach(i => {
      const missed = /^Missed call/.test(i.body || '')
      if (here && !missed) return
      pushToast({ id: 'm' + Date.now() + Math.random(), kind: 'msg', title: missed ? 'Missed call' : String(i.title).slice(0, 80), body: String(i.body).slice(0, 200), path: i.path, chat_id: i.chat_id, quiet: cfg.msgSound === false, tone: toneOf() })
      if (win && !here) win.flashFrame(true)
    })
    r.calls.forEach(c => {
      if (seenCalls.has(c.id)) return; seenCalls.add(c.id); ringing.add(c.id)
      pushToast({ id: 'c' + c.id, kind: 'call', who: String(c.who).slice(0, 60), body: String(c.title).slice(0, 120), path: c.path, audio: !!c.audio, tone: toneOf() })
      if (win && !win.isVisible()) win.flashFrame(true)
    })
  }
  // stop the ring when the caller hangs up, it is answered on another device, or it was declined
  const live = new Set(r.ringing || [])
  for (const id of [...ringing]) if (!live.has(id)) { ringing.delete(id); dropToast('c' + id) }
}
function startPoller() { loadToken(); const loop = async () => { try { await tick() } catch {} setTimeout(loop, 3000) }; loop() }
function dropToast(id) { if (toastWin && !toastWin.isDestroyed() && toastReady) toastWin.webContents.send('toast:drop', id); toastQueue = toastQueue.filter(i => i.id !== id) }


ipcMain.on('badge', (_e, n, dataUrl) => {
  tray && tray.setToolTip(n > 0 ? `SPR Workspace (${n} unread)` : 'SPR Workspace')
  if (!win) return
  if (n > 0 && dataUrl) win.setOverlayIcon(nativeImage.createFromDataURL(dataUrl), `${n} unread`); else { win.setOverlayIcon(null, ''); win.flashFrame(false) }
})
app.on('browser-window-focus', () => { if (win) win.flashFrame(false) })
// Teams-style popups (own always-on-top window): incoming calls ring with Accept / Decline, messages allow an inline reply.
let toastWin = null, toastReady = false, toastQueue = []
function ensureToast() {
  if (toastWin && !toastWin.isDestroyed()) return
  toastReady = false
  toastWin = new BrowserWindow({ width: 392, height: 120, show: false, frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, resizable: false,
    hasShadow: false, focusable: true, webPreferences: { preload: path.join(__dirname, 'toast-preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } })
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
  else if (a.action === 'decline' && /^c\d+$/.test(String(a.id))) { const id = Number(String(a.id).slice(1)); ringing.delete(id); api(`/meetings/${id}/decline`, { method: 'POST' }) }
  else if (a.action === 'reply' && a.chat_id && a.text) api(`/chats/${Number(a.chat_id)}/messages`, { method: 'POST', body: JSON.stringify({ body: String(a.text).slice(0, 4000) }) })
    .then(r => { if (toastWin && !toastWin.isDestroyed()) toastWin.webContents.send('toast:sent', a.id, !!r) })
})
const seenCalls = new Set()   // popups now come from the main-process poller above
app.on('before-quit', () => { quitting = true })
