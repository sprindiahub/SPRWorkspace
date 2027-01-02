import { useEffect, useState } from 'react'
import { Icon } from './icons'
import { RELEASE } from './release'

type Upd = { state: string; version: string; percent: number; current: string }
const desk = () => (window as any).sprDesktop?.upd

// Desktop only: an "Updates" button in the rail (dot when a new version exists) and a panel to check and install.
export function useUpdate() {
  const [u, setU] = useState<Upd | null>(null)
  useEffect(() => { const d = desk(); if (!d) return; d.get().then(setU); d.on(setU) }, [])
  return u
}

export function UpdateButton({ u, onOpen }: { u: Upd | null; onOpen: () => void }) {
  if (!u) return null
  return <button className="ri" title="Check for updates" onClick={onOpen}>
    {u.state === 'available' && <span className="st-dot" style={{ background: '#e8a400' }} />}
    <Icon n="refresh" size={20} />Updates</button>
}

export function UpdatePanel({ u, onClose }: { u: Upd; onClose: () => void }) {
  useEffect(() => { desk()?.check() }, [])
  const s = u.state, d = desk()
  return <div className="modal-bg" onClick={onClose}><div className="modal prefs" onClick={e => e.stopPropagation()} style={{ maxWidth: 420 }}>
    <div className="row" style={{ justifyContent: 'space-between' }}><h3 style={{ margin: 0 }}>App updates</h3><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon n="x" /></button></div>
    <p className="muted" style={{ margin: 0 }}>Installed version {u.current}</p>
    {(s === 'checking' || s === 'idle') && <p>Checking for updates…</p>}
    {s === 'latest' && <p><b>You are up to date.</b></p>}
    {s === 'error' && <p>Could not reach the update server. Check your connection and try again.</p>}
    {s === 'available' && <><p><b>Version {u.version} is available.</b></p><button className="btn" onClick={() => d.install()}>Update now</button><small className="mute">The app downloads it, restarts by itself and keeps you signed in.</small></>}
    {s === 'downloading' && <><p>Downloading version {u.version}… {u.percent}%</p><div style={{ height: 8, borderRadius: 4, background: 'var(--line)' }}><div style={{ width: u.percent + '%', height: 8, borderRadius: 4, background: 'var(--gold,#c9a227)' }} /></div></>}
    {s === 'installing' && <p>Installing… the app will restart in a moment.</p>}
    {s === 'latest' && <Notes />}
    {(s === 'latest' || s === 'error') && <button className="btn ghost" onClick={() => d.check()}>Check again</button>}
  </div></div>
}

const Notes = () => <div className="whatsnew"><b>New in {RELEASE.version}</b><ul>{RELEASE.notes.map(n => <li key={n}>{n}</li>)}</ul></div>

// The screens come from the server. True once the server has a newer build than the one this window loaded.
function useNewScreens() {
  const [fresh, setFresh] = useState(false)
  useEffect(() => {
    const mine = (document.querySelector('script[src*="assets/index-"]') as HTMLScriptElement | null)?.src.split('/').pop()
    if (!mine) return
    let last = Date.now()
    const look = () => { last = Date.now(); fetch('/api/app-info').then(r => r.ok ? r.json() : null).then(j => { if (j?.web) setFresh(j.web !== mine) }).catch(() => {}) }
    const back = () => { if (!document.hidden && Date.now() - last > 60000) look() }
    look(); const t = setInterval(look, 180000)
    window.addEventListener('focus', back); document.addEventListener('visibilitychange', back)
    return () => { clearInterval(t); window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back) }
  }, [])
  return fresh
}

// A card that says a new version is ready, shows the download, and after an update says once what changed.
export function UpdateCard({ u }: { u: Upd | null }) {
  const fresh = useNewScreens(), isDesk = !!desk()
  const [later, setLater] = useState(''), [seen, setSeen] = useState(() => localStorage.getItem('spr_release'))
  const s = u?.state, known = !isDesk || !!u
  const done = () => { localStorage.setItem('spr_release', RELEASE.version); setSeen(RELEASE.version) }
  if (s === 'downloading' || s === 'installing') return <div className="updcard" role="status"><Icon n="refresh" size={20} />
    <div><b>{s === 'installing' ? 'Installing. The app restarts in a moment.' : `Downloading version ${u!.version}`}</b>{s === 'downloading' && <div className="updbar"><i style={{ width: u!.percent + '%' }} /></div>}</div></div>
  if (s === 'available' && later !== u!.version) return <div className="updcard" role="status"><Icon n="refresh" size={20} />
    <div><b>Version {u!.version} is ready</b><small>The app restarts by itself and you stay signed in.</small></div>
    <button className="btn sm" onClick={() => desk().install()}>Update now</button><button className="btn sm ghost" onClick={() => setLater(u!.version)}>Later</button></div>
  if (s === 'error' && u!.version && later !== 'err') return <div className="updcard" role="alert"><Icon n="refresh" size={20} />
    <div><b>The update did not finish</b><small>Check your connection, then try again. The app keeps working as it is.</small></div>
    <button className="btn sm" onClick={() => desk().check()}>Try again</button><button className="btn sm ghost" onClick={() => setLater('err')}>Later</button></div>
  if (fresh && later !== 'web') return <div className="updcard" role="status"><Icon n="refresh" size={20} />
    <div><b>A new version is ready</b><small>Refreshing takes a second. Send or copy anything half typed first.</small></div>
    <button className="btn sm" onClick={() => location.reload()}>Refresh now</button><button className="btn sm ghost" onClick={() => setLater('web')}>Later</button></div>
  if (!fresh && known && s !== 'available' && seen !== RELEASE.version && (!isDesk || u!.current === RELEASE.version)) return <div className="updcard new" role="status">
    <div><b>Updated to version {RELEASE.version}</b><ul>{RELEASE.notes.map(n => <li key={n}>{n}</li>)}</ul></div><button className="btn sm" onClick={done}>Got it</button></div>
  return null
}
