import { ReactNode, useEffect, useState } from 'react'
import { Person, initials } from './api'
import { Icon } from './icons'

export const Avatar = ({ p }: { p: { name: string; pastel_color: string } }) =>
  <span className="avatar" title={p.name} style={{ background: p.pastel_color }}>{initials(p.name)}</span>
export const Avatars = ({ list }: { list: Person[] }) => <span className="avs">{list.slice(0, 5).map(p => <Avatar key={p.id} p={p} />)}{list.length > 5 && <span className="avatar" style={{ background: 'var(--hover)' }}>+{list.length - 5}</span>}</span>
export const Prio = ({ v }: { v: string }) => <span className={`badge prio-${v}`}>{v}</span>
export const Status = ({ v }: { v: string }) => <span className={`badge st-${v}`}>{v}</span>

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return <div className="modal-bg" onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <div className="modal"><div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>{title}</h2><button className="icon-btn" aria-label="Close" onClick={onClose}><Icon n="x" size={18} /></button></div>{children}</div></div>
}

export const isOnline = (s?: string | null) => !!s && Date.now() - new Date(s).getTime() < 90000
let photoMap: Record<string, string> = {}
export const setPhotos = (m: Record<string, string>) => { photoMap = m; window.dispatchEvent(new Event('photos')) }
export const Ava = ({ p, size = 36, online }: { p: { id?: number; name: string; pastel_color: string; last_seen?: string | null; photo?: string | null }; size?: number; online?: boolean }) => {
  const [, tick] = useState(0)
  useEffect(() => { const f = () => tick(n => n + 1); window.addEventListener('photos', f); return () => window.removeEventListener('photos', f) }, [])
  const ph = p.photo || (p.id != null ? photoMap[String(p.id)] : undefined)
  return <span className="ava" style={{ width: size, height: size, background: p.pastel_color, fontSize: Math.max(11, size * 0.36) }} title={p.name}>
    {ph ? <img src={'/api/photo/' + ph} alt={p.name} /> : initials(p.name)}
    {online !== undefined && <i className={'dot' + (online ? ' on' : '')} />}</span>
}

let push: (m: string) => void = () => {}
export const toast = (m: string) => push(m)
export function Toaster() {
  const [m, setM] = useState('')
  useEffect(() => { push = (x: string) => { setM(x); setTimeout(() => setM(''), 2600) } }, [])
  return m ? <div className="toast">{m}</div> : null
}
export const Err = ({ e }: { e: string }) => e ? <div className="notice err">{e}</div> : null
