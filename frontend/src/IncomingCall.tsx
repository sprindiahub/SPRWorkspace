import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { api } from './api'
import { Ava } from './ui'
import { Icon } from './icons'
import { ding, startRing, stopRing } from './ring'

type Call = { id: number; who: string; title: string; path: string; audio?: boolean }
type Feed = { msg: number; note: number; call: number; calls: Call[]; ringing?: number[]; items: { title: string }[] }

// Browser / phone app: while SPR Workspace is open, an incoming call rings with Accept / Decline, and new messages ding.
// (The installed Windows app has its own pop-up; closed apps are reached by Web Push, see push.ts.)
export default function IncomingCall() {
  const nav = useNavigate(), loc = useLocation()
  const [calls, setCalls] = useState<Call[]>([])
  const seen = useRef(new Set<number>()), cur = useRef({ msg: -1, note: -1, call: -1 })
  useEffect(() => {
    if ((window as any).sprDesktop) return
    let live = true
    const tick = () => {
      if (document.hidden && !('serviceWorker' in navigator)) return
      const c = cur.current
      api.get<Feed>(`/notify/feed?msg=${c.msg}&note=${c.note}&call=${c.call}`).then(r => {
        if (!live) return
        const first = c.msg < 0
        cur.current = { msg: r.msg, note: r.note, call: r.call }
        if (first) return
        if (r.ringing) setCalls(p => { const n = p.filter(x => r.ringing!.includes(x.id)); return n.length === p.length ? p : n })
        const fresh = r.calls.filter(x => !seen.current.has(x.id))
        fresh.forEach(x => seen.current.add(x.id))
        if (fresh.length) setCalls(p => [...p, ...fresh])
        else if (r.items.length && !document.hidden) ding()
      }).catch(() => {})
    }
    tick(); const t = setInterval(tick, 3000); return () => { live = false; clearInterval(t) }
  }, [])
  useEffect(() => { if (calls.length) startRing(); else stopRing(); return stopRing }, [calls.length > 0])
  useEffect(() => {
    if (!calls.length) return
    const t = setTimeout(() => setCalls(p => p.slice(1)), 45000); return () => clearTimeout(t)
  }, [calls[0]?.id])
  useEffect(() => { if (loc.pathname.startsWith('/meet/')) setCalls([]) }, [loc.pathname])
  const c = calls[0]
  if (!c) return null
  const drop = () => { api.post(`/meetings/${c.id}/decline`).catch(() => {}); setCalls(p => p.slice(1)) }
  const go = (audio: boolean) => { const id = c.path.split('?')[0]; setCalls(p => p.slice(1)); nav(id + '?join=1' + (audio || c.audio ? '&audio=1' : '')) }
  return <div className="incall" role="alertdialog" aria-label="Incoming call">
    <div className="incall-ava"><Ava p={{ name: c.who, pastel_color: '#b9e6d3' }} size={56} /></div>
    <div className="incall-txt"><b>{c.who}</b><small>{document.querySelector('.room') ? 'Is calling. Accepting ends your current call' : c.audio ? 'Incoming audio call' : 'Incoming video call'}</small></div>
    <div className="incall-btns">
      <button className="ic-btn dec" onClick={drop} aria-label="Decline"><Icon n="phone" size={22} /></button>
      {!c.audio && <button className="ic-btn aud" onClick={() => go(true)} aria-label="Accept with audio only"><Icon n="mic" size={20} /></button>}
      <button className="ic-btn acc" onClick={() => go(false)} aria-label="Accept"><Icon n={c.audio ? 'phone' : 'video'} size={22} /></button>
    </div>
  </div>
}
