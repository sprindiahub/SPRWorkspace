import { useEffect, useState } from 'react'
import { Icon } from './icons'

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
    {(s === 'latest' || s === 'error') && <button className="btn ghost" onClick={() => d.check()}>Check again</button>}
  </div></div>
}
