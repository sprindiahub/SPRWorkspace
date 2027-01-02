import { ReactNode, useEffect, useRef, useState } from 'react'
import { Person, initials } from './api'
import { Icon } from './icons'

export const Avatar = ({ p }: { p: { name: string; pastel_color: string } }) =>
  <span className="avatar" title={p.name} style={{ background: p.pastel_color }}>{initials(p.name)}</span>
export const Avatars = ({ list }: { list: Person[] }) => <span className="avs">{list.slice(0, 5).map(p => <Avatar key={p.id} p={p} />)}{list.length > 5 && <span className="avatar" style={{ background: 'var(--hover)' }}>+{list.length - 5}</span>}</span>
export const Prio = ({ v }: { v: string }) => <span className={`badge prio-${v}`}>{v}</span>
export const Status = ({ v }: { v: string }) => <span className={`badge st-${v}`}>{v}</span>

/** Escape closes the top-most dialog only. */
const stack: (() => void)[] = []
window.addEventListener('keydown', e => { if (e.key === 'Escape' && stack.length) { e.stopPropagation(); stack[stack.length - 1]() } }, true)
export function useEscape(fn: () => void) {
  const r = useRef(fn); r.current = fn
  useEffect(() => { const f = () => r.current(); stack.push(f); return () => { stack.splice(stack.indexOf(f), 1) } }, [])
}
export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEscape(onClose)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { const back = document.activeElement as HTMLElement | null; if (!box.current?.contains(document.activeElement)) box.current?.focus(); return () => back?.focus?.() }, [])
  return <div className="modal-bg" onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <div className={'modal' + (wide ? ' wide' : '')} ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}><div className="row modal-top"><h2>{title}</h2><button className="icon-btn" aria-label="Close" onClick={onClose}><Icon n="x" size={18} /></button></div>{children}</div></div>
}

export const STATUS_TEXT: Record<string, string> = { available: 'Available', busy: 'Busy', dnd: 'Do not disturb', away: 'Away', incall: 'In a call', presenting: 'Presenting' }
export const photoOf = (id: number) => photoMap[String(id)] ? '/api/photo/' + photoMap[String(id)] : ''
export const isOnline = (s?: string | null) => !!s && Date.now() - new Date(s).getTime() < 90000
let photoMap: Record<string, string> = {}
export const setPhotos = (m: Record<string, string>) => { photoMap = m; window.dispatchEvent(new Event('photos')) }
export const Ava = ({ p, size = 36, online, status }: { p: { id?: number; name: string; pastel_color: string; last_seen?: string | null; photo?: string | null }; size?: number; online?: boolean; status?: string }) => {
  const [, tick] = useState(0)
  useEffect(() => { const f = () => tick(n => n + 1); window.addEventListener('photos', f); return () => window.removeEventListener('photos', f) }, [])
  if (status === 'incall' || status === 'presenting') online = online === undefined ? undefined : true
  const ph = p.photo || (p.id != null ? photoMap[String(p.id)] : undefined)
  return <span className="ava" style={{ width: size, height: size, background: p.pastel_color, fontSize: Math.max(11, size * 0.36) }} title={p.name}>
    {ph ? <img src={'/api/photo/' + ph} alt={p.name} /> : initials(p.name)}
    {online !== undefined && <i className={'dot' + (online ? ' on ' + (status === 'incall' || status === 'presenting' ? 'busy' : status || 'available') : '')} title={online ? STATUS_TEXT[status || ''] || 'Available' : 'Offline'} />}</span>
}

type Toast = { id: number; text: string; out?: boolean }
let push: (m: string) => void = () => {}
let tid = 0
export const toast = (m: string) => push(m)
export function Toaster() {
  const [list, setList] = useState<Toast[]>([])
  useEffect(() => {
    push = (text: string) => {
      const id = ++tid
      setList(l => [...l.slice(-2), { id, text }])
      setTimeout(() => setList(l => l.map(t => t.id === id ? { ...t, out: true } : t)), 3000)
      setTimeout(() => setList(l => l.filter(t => t.id !== id)), 3220)
    }
  }, [])
  return <div className="toasts" role="status" aria-live="polite">{list.map(t => <div key={t.id} className={'toast' + (t.out ? ' out' : '')}>{t.text}</div>)}</div>
}
export const Err = ({ e }: { e: string }) => e ? <div className="notice err">{e}</div> : null
