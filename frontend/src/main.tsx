import React, { useCallback, useEffect, useState } from 'react'
import ReactDOM from 'react-dom/client'
import { flushSync } from 'react-dom'
import { BrowserRouter, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { api, auth, isSA, roleLabel, User } from './api'
import { Icon } from './icons'
import { Ava, Err, Toaster, setPhotos, toast, useEscape } from './ui'
import Command, { Shortcuts } from './Command'
import Login from './pages/Login'
import Profile from './pages/Profile'
import Dashboard from './pages/Dashboard'
import Workspace from './pages/Workspace'
import Archive from './pages/Archive'
import Notifications from './pages/Notifications'
import ChatsPage from './pages/Chat'
import TeamsPage from './pages/Teams'
import Admin from './pages/Admin'
import CalendarPage from './pages/Calendar'
import MeetingRoom from './pages/MeetingRoom'
import IncomingCall from './IncomingCall'
import Prefs, { statusColor, pushPrefs, STATUSES } from './Prefs'
import CallsPage from './pages/Calls'
import { UpdateButton, UpdateCard, UpdatePanel, useUpdate } from './Updater'
import { enablePush, saveToken } from './push'
import './styles.css'

let deferredInstall: any = null
window.addEventListener('beforeinstallprompt', (e: any) => { e.preventDefault(); deferredInstall = e })
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker?.register('/sw.js').catch(() => {})
const isStandalone = () => window.matchMedia('(display-mode:standalone)').matches || (navigator as any).standalone === true
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent)

const dark0 = localStorage.getItem('spr_dark') !== '0'
document.documentElement.dataset.theme = dark0 ? 'dark' : 'light'

function TasksBar() {
  const items: [string, string][] = [['/tasks', 'Overview'], ['/workspace', 'Task board'], ['/archive', 'Archive']]
  return <div className="chiprow" style={{ padding: '14px 32px 0' }}>{items.map(([to, l]) => <NavLink key={to} to={to} className={({ isActive }) => 'fchip' + (isActive ? ' on' : '')}>{l}</NavLink>)}</div>
}

function ProfileMenu({ user, note, status, onStatus, onProfile, onPrefs, onOut, onClose }: { user: User; note: string; status: string; onStatus: (s: string) => void; onProfile: () => void; onPrefs: () => void; onOut: () => void; onClose: () => void }) {
  const [open, setOpen] = useState(false)
  useEscape(onClose)
  const set = (k: string, minutes: number | null = null) => api.put('/me/status', { status: k, minutes: k === 'available' ? null : minutes }).then(() => onStatus(k)).catch(() => {})
  const cur = STATUSES.find(x => x.k === status) || STATUSES[0]
  return <><div className="pmenu-bg" onClick={onClose} /><div className="pmenu" role="menu">
    <div className="pmenu-top"><b style={{ fontSize: 13 }}>SPR Workspace</b><button onClick={() => { onClose(); onOut() }}>Sign out</button></div>
    <div className="pmenu-me">
      <button className="pmenu-ava" aria-label="Change or add profile picture" title="Change or add profile picture" onClick={() => { onClose(); onProfile() }}><Ava p={user} size={84} /><i><Icon n="edit" size={22} /></i></button>
      <b>{user.name}</b><small>{user.email || user.username}</small>
      <button className="pmenu-link" onClick={() => { onClose(); onProfile() }}>View account</button>
    </div>
    {note && <button className="pmenu-note" title="Change status message" onClick={() => { onClose(); onPrefs() }}>{note}</button>}
    <button className="pmenu-row" aria-expanded={open} onClick={() => setOpen(!open)}><i className="pf-dot" style={{ background: cur.color }} /><span className="grow">{cur.label}</span><Icon n="chevdown" size={14} style={{ transform: open ? 'rotate(180deg)' : undefined }} /></button>
    <div className={'pmenu-sub' + (open ? ' on' : '')}>{STATUSES.map(x => <button key={x.k} className="pmenu-row" onClick={() => { set(x.k, 60 * 8); setOpen(false) }}><i className="pf-dot" style={{ background: x.color }} />{x.label}{status === x.k && <Icon n="check" size={14} />}</button>)}</div>
    <button className="pmenu-row" onClick={() => { set(status === 'dnd' ? 'available' : 'dnd', 60); toast(status === 'dnd' ? 'Notifications back on' : 'Notifications paused for 1 hour'); onClose() }}><Icon n={status === 'dnd' ? 'bell' : 'belloff'} size={18} /><span className="grow">{status === 'dnd' ? 'Resume notifications' : 'Pause notifications'}</span></button>
    <button className="pmenu-row" onClick={() => { onClose(); onPrefs() }}><Icon n="settings" size={18} /><span className="grow">{note ? 'Status and sounds' : 'Set a status message, ringtone and sounds'}</span></button>
    <hr />
    <button className="pmenu-row" onClick={() => { onClose(); onOut() }}><Icon n="userplus" size={18} /><span className="grow">Sign in with another account</span></button>
  </div></>
}

function Shell({ user, onOut, onUser }: { user: User; onOut: () => void; onUser: (u: User) => void }) {
  const [prof, setProf] = useState(false), [pmenu, setPmenu] = useState(false)
  useEffect(() => { const f = () => api.get<Record<string, string>>('/people/photos').then(setPhotos).catch(() => {}); f(); const t = setInterval(f, 60000); return () => clearInterval(t) }, [])
  const [more, setMore] = useState(false), [dark, setDark] = useState(dark0), [unread, setUnread] = useState(0), [chatUnread, setChatUnread] = useState(0)
  const nav = useNavigate(), loc = useLocation()
  const poll = useCallback(() => {
    api.get<{ count: number }>('/notifications/unread-count').then(r => setUnread(r.count)).catch(() => {})
    api.get<{ count: number }>('/chats/unread-count').then(r => setChatUnread(r.count)).catch(() => {})
  }, [])
  useEffect(() => { poll(); const t = setInterval(() => { if (!document.hidden) poll() }, 8000); return () => clearInterval(t) }, [poll])
  useEffect(() => { window.addEventListener('notif-changed', poll); window.addEventListener('chats-changed', poll); return () => { window.removeEventListener('notif-changed', poll); window.removeEventListener('chats-changed', poll) } }, [poll])
  useEffect(() => { const s = () => { if (!document.hidden) api.post('/me/seen').catch(() => {}) }; s(); const t = setInterval(s, 45000); return () => clearInterval(t) }, [])
  const [hasDesk, setHasDesk] = React.useState(false)
  useEffect(() => { if (!(window as any).sprDesktop) api.get('/app-info').then((r: any) => setHasDesk(!!r.desktop)).catch(() => {}) }, [])
  // Desktop app: the tray app itself polls for calls and messages in the background (even with this window closed).
  // Here we only hand it the sign-in, our sound choices and the unread badge for the taskbar.
  useEffect(() => {
    const d = (window as any).sprDesktop; if (!d) return
    d.onOpen?.((p: string) => nav(p))
    if (d.auth) { d.auth(auth.token() || ''); pushPrefs(); return }
    // Desktop 1.2.x has no background poller of its own: keep toasting from this window until it is updated to 1.3.
    d.onReply?.((chatId: number, text: string) => { api.post(`/chats/${chatId}/messages`, { body: text }).catch(() => {}) })
    let msg = -1, note = -1, call = -1, live = true
    const tick = () => api.get<{ msg: number; note: number; call: number; calls: { id: number; who: string; title: string; path: string; audio?: boolean }[]; items: { title: string; body: string; path: string; chat_id?: number }[] }>(`/notify/feed?msg=${msg}&note=${note}&call=${call}`).then(r => {
      if (!live) return
      r.items.forEach(i => d.notify(i.title, i.body, i.path, i.chat_id)); r.calls.forEach(c => d.ring(c.id, c.who, c.title, c.path, c.audio)); msg = r.msg; note = r.note; call = r.call
    }).catch(() => {})
    tick(); const t = setInterval(tick, 3000); return () => { live = false; clearInterval(t) }
  }, [])
  useEffect(() => {
    const d = (window as any).sprDesktop; if (!d) return
    const n = unread + chatUnread; let icon = ''
    if (n > 0) { try { const c = document.createElement('canvas'); c.width = c.height = 32; const x = c.getContext('2d')!; x.fillStyle = '#c4314b'; x.beginPath(); x.arc(16, 16, 16, 0, 7); x.fill(); x.fillStyle = '#fff'; x.font = 'bold 19px Segoe UI, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(n > 9 ? '9+' : String(n), 16, 17); icon = c.toDataURL('image/png') } catch { /* badge icon is optional */ } }
    d.badge(n, icon)
  }, [unread, chatUnread])
  const [note, setNote] = useState(user.status_msg || ''), [find, setFind] = useState(false), [keys, setKeys] = useState(false)
  useEffect(() => { setNote(user.status_msg || '') }, [user.status_msg])
  useEffect(() => {
    const to = ['/notifications', '/chat', '/calendar', '/calls', '/teams', '/tasks']
    const f = (e: KeyboardEvent) => {
      const c = e.ctrlKey || e.metaKey, k = e.key.toLowerCase()
      if (c && !e.shiftKey && k === 'k') { e.preventDefault(); setFind(v => !v) }
      else if (c && k === '/') { e.preventDefault(); setKeys(v => !v) }
      else if (e.altKey && !c && /^Digit[1-6]$/.test(e.code)) { e.preventDefault(); nav(to[+e.code.slice(5) - 1]) }
      else if (e.altKey && !c && e.code === 'KeyN') { e.preventDefault(); nav('/chat?new=1') }
    }
    window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f)
  }, [nav])
  const [status, setStatus] = useState<string>((user as any).status || 'available')
  const [showPrefs, setShowPrefs] = useState(false), [showUpd, setShowUpd] = useState(false), upd = useUpdate()
  const [pushState, setPushState] = useState<string>('')
  useEffect(() => { if (!(window as any).sprDesktop) enablePush(false).then(setPushState) }, [])
  const turnOn = async () => setPushState(await enablePush(true))
  const install = async () => { if (deferredInstall) { deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null } else alert(isIOS ? 'To add to your home screen: tap Share in Safari, then "Add to Home Screen".' : 'To add to your home screen: open the browser menu and choose "Install app" or "Add to Home screen".') }
  const flip = () => { const d = !dark; setDark(d); localStorage.setItem('spr_dark', d ? '1' : '0'); document.documentElement.dataset.theme = d ? 'dark' : 'light' }
  const out = () => { flushSync(() => setCall(null)); (window as any).sprDesktop?.auth?.(''); auth.clear(); onOut(); nav('/') }
  // The call outlives its page: leaving /meet/… keeps it running in a small window until someone hangs up.
  const meetId = Number(/^\/meet\/(\d+)/.exec(loc.pathname)?.[1] || 0), [call, setCall] = useState<{ id: number; search: string } | null>(null)
  useEffect(() => { if (meetId) setCall(c => c?.id === meetId ? c : { id: meetId, search: loc.search }) }, [loc.key])
  const full = /^\/(chat|teams|calendar|calls)/.test(loc.pathname)
  const task = /^\/(tasks|workspace|archive)/.test(loc.pathname)
  const item = (to: string, label: string, icon: string, badge?: number) =>
    <NavLink to={to} className={({ isActive }) => (isActive || (to === '/tasks' && task) ? 'active' : '')}><span style={{ position: 'relative', display: 'grid' }}><Icon n={icon as any} size={22} />{!!badge && <em>{badge > 99 ? '99+' : badge}</em>}</span>{label}</NavLink>
  return <div className="shell">
    <header className="appbar"><img className="logo-img" src="/spr_logo_white.png" alt="SPR" /><b>SPR Workspace</b><span className="grow" /><button className="icon-btn" aria-label="Search" onClick={() => setFind(true)}><Icon n="search" size={21} /></button></header>
    <header className="topbar">
      <div className="tb-l"><img className="logo-img" src="/spr_logo_white.png" alt="SPR" /><b>SPR Workspace</b></div>
      <button className="tb-find" onClick={() => setFind(true)}><Icon n="search" size={16} /><span>Search people, chats and messages</span><kbd>Ctrl K</kbd></button>
      <div className="tb-r">
        <button className="icon-btn" title="Keyboard shortcuts (Ctrl /)" aria-label="Keyboard shortcuts" onClick={() => setKeys(true)}><Icon n="keyboard" size={19} /></button>
        <button className="icon-btn" title={dark ? 'Light mode' : 'Dark mode'} aria-label={dark ? 'Light mode' : 'Dark mode'} onClick={flip}><Icon n={dark ? 'sun' : 'moon'} size={19} /></button>
        <button className="tb-me" title={user.name} aria-label="Your account and status" aria-expanded={pmenu} onClick={() => setPmenu(!pmenu)}><Ava p={user} size={34} /><span className="st-dot" style={{ background: statusColor(status) }} /></button>
      </div>
    </header>
    <aside className="rail">
      {item('/notifications', 'Activity', 'activity', unread)}
      {item('/chat', 'Chat', 'chat', chatUnread)}
      {item('/calendar', 'Calendar', 'calendar')}
      {item('/calls', 'Calls', 'phone')}
      {item('/teams', 'Teams', 'users')}
      {item('/tasks', 'Tasks', 'check')}
      {isSA(user) && item('/admin', 'Admin', 'settings')}
      <span className="grow" />
      {hasDesk && <a className="ri" title="Download the Windows desktop app" href="/downloads/desktop" download><Icon n="install" size={20} />Desktop</a>}
      <UpdateButton u={upd} onOpen={() => setShowUpd(true)} />
    </aside>
    {!showUpd && !call && !meetId && <UpdateCard u={upd} />}
    {showUpd && upd && <UpdatePanel u={upd} onClose={() => setShowUpd(false)} />}
    {find && <Command me={user} onClose={() => setFind(false)} onKeys={() => setKeys(true)} onPrefs={() => setShowPrefs(true)} onFlip={flip} />}
    {keys && <Shortcuts onClose={() => setKeys(false)} />}
    {showPrefs && <Prefs note={note} onNote={setNote} status={status} onStatus={setStatus} onClose={() => setShowPrefs(false)} />}
    {pmenu && <ProfileMenu user={user} note={note} status={status} onStatus={setStatus} onProfile={() => setProf(true)} onPrefs={() => setShowPrefs(true)} onOut={out} onClose={() => setPmenu(false)} />}
    {prof && <Profile user={user} onUser={onUser} onClose={() => setProf(false)} />}
    {pushState === 'off' && <div className="pushbar"><Icon n="bell" size={18} /><span>Get a ring for calls and an alert for messages, even when the app is closed.</span><button className="btn sm" onClick={turnOn}>Turn on</button><button className="icon-btn" aria-label="Dismiss" onClick={() => setPushState('dismissed')}><Icon n="x" size={16} /></button></div>}
    <main className={full ? 'fill' : ''} key={loc.pathname.split('/')[1]}>
      {task && <TasksBar />}
      <Routes>
        <Route path="/" element={<Navigate to="/chat" replace />} />
        <Route path="/chat" element={<ChatsPage me={user} />} />
        <Route path="/chat/:id" element={<ChatsPage me={user} />} />
        <Route path="/teams" element={<TeamsPage me={user} />} />
        <Route path="/teams/:id" element={<TeamsPage me={user} />} />
        <Route path="/calendar" element={<CalendarPage me={user} />} />
        <Route path="/calendar/:id" element={<CalendarPage me={user} />} />
        <Route path="/calls" element={<CallsPage me={user} />} />
        <Route path="/meet/:id" element={null} />
        <Route path="/tasks" element={<Dashboard />} />
        <Route path="/workspace" element={<Workspace user={user} />} />
        <Route path="/workspace/:id" element={<Workspace user={user} />} />
        <Route path="/archive" element={<Archive user={user} />} />
        <Route path="/notifications" element={<Notifications />} />
        <Route path="/admin" element={isSA(user) ? <Admin me={user} /> : <Navigate to="/" />} />
        <Route path="*" element={<Navigate to="/" />} />
      </Routes>
    </main>
    {call && <MeetingRoom key={call.id} me={user} id={call.id} search={call.search} mini={meetId !== call.id} onEnd={() => setCall(c => c?.id === call.id ? null : c)} />}
    <nav className="tabbar">
      <NavLink to="/chat"><span><Icon n="chat" size={22} />{!!chatUnread && <em>{chatUnread > 99 ? '99+' : chatUnread}</em>}</span>Chat</NavLink>
      <NavLink to="/calendar"><span><Icon n="calendar" size={22} /></span>Calendar</NavLink>
      <NavLink to="/tasks" className={() => (task ? 'active' : '')}><span><Icon n="check" size={22} /></span>Tasks</NavLink>
      <NavLink to="/notifications"><span><Icon n="activity" size={22} />{!!unread && <em>{unread > 99 ? '99+' : unread}</em>}</span>Activity</NavLink>
      <button className={more ? 'on' : ''} onClick={() => setMore(true)}><span><Icon n="more" size={22} /></span>More</button>
    </nav>
    {more && <div className="sheet-bg" onClick={() => setMore(false)}><div className="sheet" onClick={e => e.stopPropagation()}>
      <div className="sheet-grab" />
      <div className="row" style={{ gap: 12, marginBottom: 6 }} onClick={() => { setMore(false); setProf(true) }}><Ava p={user} size={46} /><div><b>{user.name}</b><br /><small className="mute">{note || user.email || roleLabel(user)}</small></div></div>
      <button className="sheet-item" onClick={() => { setMore(false); setProf(true) }}><Icon n="user" size={18} /> My profile</button>
      <button className="sheet-item" onClick={() => { setMore(false); setShowPrefs(true) }}><i className="pf-dot" style={{ background: statusColor(status) }} /> Status and sounds</button>
      <button className="sheet-item" onClick={() => { setMore(false); nav('/calls') }}><Icon n="phone" size={18} /> Calls</button>
      <button className="sheet-item" onClick={() => { setMore(false); nav('/teams') }}><Icon n="users" size={18} /> Teams</button>
      {isSA(user) && <button className="sheet-item" onClick={() => { setMore(false); nav('/admin') }}><Icon n="settings" size={18} /> Admin console</button>}
      {!isStandalone() && <button className="sheet-item" onClick={() => { setMore(false); install() }}><Icon n="install" size={18} /> Add to home screen</button>}
      {pushState && pushState !== 'on' && pushState !== 'unsupported' && <button className="sheet-item" onClick={() => { setMore(false); turnOn() }}><Icon n="bell" size={18} /> Turn on call and message alerts</button>}
      <button className="sheet-item" onClick={flip}><Icon n={dark ? 'sun' : 'moon'} size={18} /> {dark ? 'Light mode' : 'Dark mode'}</button>
      <button className="sheet-item danger" onClick={() => { setMore(false); out() }}><Icon n="logout" size={18} /> Sign out</button>
    </div></div>}
    <IncomingCall />
    <Toaster />
  </div>
}

function App() {
  const desk = (window as any).sprDesktop
  const [user, setUser] = useState<User | null>(auth.token() ? auth.user() : null), [wait, setWait] = useState(!user && !!desk?.token)
  // The desktop app remembers the sign-in too, so moving between the public and the office address does not ask again
  useEffect(() => {
    if (!wait) return
    (async () => {
      const t = await desk.token(); if (!t) return
      const r = await fetch('/api/auth/me', { headers: { Authorization: 'Bearer ' + t } })
      if (r.ok) { const d = await r.json(); auth.set(d.token || t, d.user); setUser(d.user) } else if (r.status === 401) desk.auth('')
    })().catch(() => {}).finally(() => setWait(false))
  }, [])
  // Staying signed in: the server hands out a fresh token once a day to whoever is using the app
  const id = user?.id
  useEffect(() => {
    if (!id) return
    const renew = () => api.get<{ user: User; token: string | null }>('/auth/me').then(r => {
      if (r.token && auth.token()) { auth.set(r.token, r.user); desk?.auth?.(r.token); if (!desk) saveToken() }
      setUser(u => u && r.user)
    }).catch(() => {})
    renew(); const t = setInterval(renew, 6 * 3600e3); return () => clearInterval(t)
  }, [id])
  if (wait) return null
  return <BrowserRouter>{user ? <Shell user={user} onOut={() => setUser(null)} onUser={setUser} /> : <Login onIn={setUser} />}</BrowserRouter>
}
ReactDOM.createRoot(document.getElementById('root')!).render(<App />)
