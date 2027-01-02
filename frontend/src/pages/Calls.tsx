import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, fmtDur, PersonHit, qs, User } from '../api'
import { Icon } from '../icons'
import { Ava, isOnline, toast } from '../ui'

type CallRow = { id: number; direction: 'outgoing' | 'incoming' | 'missed' | 'declined'; answered?: boolean; title: string; start_at: string; seconds: number; live: boolean; chat_id: number | null; people: (PersonHit & { photo?: string | null })[]; count: number }
type Filter = 'all' | 'missed' | 'incoming' | 'outgoing'
const SD_KEY = 'spr_speeddial'

export default function CallsPage({ me }: { me: User }) {
  const nav = useNavigate(), [rows, setRows] = useState<CallRow[]>([]), [f, setF] = useState<Filter>('all'), [t, setT] = useState(''), [hits, setHits] = useState<PersonHit[]>([])
  const [sd, setSd] = useState<PersonHit[]>(() => { try { return JSON.parse(localStorage.getItem(SD_KEY) || '[]') } catch { return [] } }), [adding, setAdding] = useState(false)
  const load = useCallback(() => api.get<{ calls: CallRow[] }>('/calls').then(r => setRows(r.calls)).catch(() => {}), [])
  useEffect(() => { load(); const i = setInterval(() => { if (!document.hidden) load() }, 15000); return () => clearInterval(i) }, [load])
  useEffect(() => {
    if (t.trim().length < 1) { setHits([]); return }
    const h = setTimeout(() => api.get<{ people: PersonHit[] }>('/people?' + qs({ q: t })).then(r => setHits(r.people.filter(p => p.id !== me.id).slice(0, 6))).catch(() => {}), 200)
    return () => clearTimeout(h)
  }, [t, me.id])
  const call = async (p: { id: number; name: string }, audio = false) => {
    try {
      const d = await api.post<{ id: number }>('/direct', { user_id: p.id })
      const r = await api.post<{ meeting: { id: number } }>('/meetings/instant', { chat_id: d.id, audio })
      nav('/meet/' + r.meeting.id + '?call=1&join=1&to=' + encodeURIComponent(p.name) + (audio ? '&audio=1' : ''))
    } catch (e: any) { toast(e.message) }
  }
  const saveSd = (a: PersonHit[]) => { setSd(a); localStorage.setItem(SD_KEY, JSON.stringify(a)) }
  const shown = rows.filter(r => f === 'all' || r.direction === f || (f === 'incoming' && r.direction === 'declined'))
  const day = (s: string) => { const d = new Date(s), n = new Date(), y = new Date(); y.setDate(n.getDate() - 1); const same = (a: Date, b: Date) => a.toDateString() === b.toDateString()
    return (same(d, n) ? 'Today' : same(d, y) ? 'Yesterday' : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })) + ', ' + d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }) }
  const label = (r: CallRow) => r.people.length ? r.people.map(p => p.name).join(', ') + (r.count > r.people.length ? ` +${r.count - r.people.length}` : '') : r.title
  return <div className="calls">
    <aside className="calls-l">
      <h2>Calls</h2>
      <div className="calls-dial"><input type="search" placeholder="Type a name" value={t} onChange={e => setT(e.target.value)} />
        <button className="btn" disabled={!hits.length} onClick={() => call(hits[0])}><Icon n="phone" size={16} /> Call</button></div>
      {hits.length > 0 && <div className="calls-hits">{hits.map(p => <div key={p.id} className="prow pick"><Ava p={p} size={32} online={isOnline(p.last_seen || null)} /><span><b>{p.name}</b><small>{[p.title, p.department].filter(Boolean).join(', ') || p.email}</small></span>
        <button className="icon-btn" aria-label="Audio call" title="Audio call" onClick={() => call(p, true)}><Icon n="phone" size={17} /></button>
        <button className="icon-btn" aria-label="Video call" title="Video call" onClick={() => call(p)}><Icon n="video" size={17} /></button></div>)}</div>}
      <span className="grow" />
      <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.7 }}><div><Icon n="phone" size={13} /> Calls ring on the desktop app and the phone.</div></div>
    </aside>
    <section className="calls-m">
      <h2>History</h2>
      <div className="calls-chips">{(['all', 'missed', 'incoming', 'outgoing'] as Filter[]).map(k => <button key={k} className={'fchip' + (f === k ? ' on' : '')} onClick={() => setF(k)}>{k[0].toUpperCase() + k.slice(1)}</button>)}</div>
      <div className="calls-list">
        {!shown.length && <div className="sd-empty">{rows.length ? 'No calls in this view.' : 'No calls yet. Type a name to make your first call.'}</div>}
        {shown.map(r => { const p = r.people[0]
          return <div key={r.id} className="crow" role="button" tabIndex={0} onClick={() => r.chat_id ? nav('/chat/' + r.chat_id) : undefined} onKeyDown={e => { if (e.key === 'Enter' && e.target === e.currentTarget && r.chat_id) nav('/chat/' + r.chat_id) }}>
            {p ? <Ava p={p} size={40} /> : <span className="ava gbadge" style={{ width: 40, height: 40 }}><Icon n="phone" size={18} /></span>}
            <span className="ci"><b>{label(r)}</b><small className={r.direction === 'missed' ? 'missed' : ''}><Icon n="phone" size={12} style={r.direction === 'incoming' ? { transform: 'scaleX(-1)' } : undefined} /> {r.live ? 'In progress' : r.direction === 'missed' ? 'Missed' : r.direction === 'declined' ? 'You declined' : r.direction === 'incoming' ? 'Incoming' : 'Outgoing'}</small></span>
            <span className="cd">{day(r.start_at)}<br />{r.seconds ? fmtDur(r.seconds) : r.direction === 'outgoing' && !r.live ? 'Not answered' : ''}</span>
            {p && <span className="ca"><button className="icon-btn" aria-label="Call back" title="Call back" onClick={e => { e.stopPropagation(); call(p) }}><Icon n="phone" size={17} /></button></span>}
          </div> })}
      </div>
    </section>
    <aside className="calls-r">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}><h3 style={{ margin: 0 }}>Speed dial</h3><button className="btn ghost sm" onClick={() => setAdding(!adding)}><Icon n="plus" size={14} /> Add</button></div>
      {adding && <SdAdd me={me} have={sd} onPick={p => { saveSd([...sd, p]); setAdding(false) }} />}
      {!sd.length && !adding && <div className="sd-empty"><Icon n="phone" size={28} /><p>Add the people you call most to reach them in one click.</p></div>}
      {sd.map(p => <div key={p.id} className="sd-item"><Ava p={p} size={34} /><span><b>{p.name}</b><small className="muted">{p.title || 'User'}</small></span>
        <button className="icon-btn" aria-label="Call" onClick={() => call(p)}><Icon n="phone" size={17} /></button>
        <button className="icon-btn" aria-label="Remove" onClick={() => saveSd(sd.filter(x => x.id !== p.id))}><Icon n="x" size={15} /></button></div>)}
    </aside>
  </div>
}

function SdAdd({ me, have, onPick }: { me: User; have: PersonHit[]; onPick: (p: PersonHit) => void }) {
  const [t, setT] = useState(''), [hits, setHits] = useState<PersonHit[]>([])
  useEffect(() => {
    if (!t.trim()) { setHits([]); return }
    const h = setTimeout(() => api.get<{ people: PersonHit[] }>('/people?' + qs({ q: t })).then(r => setHits(r.people.filter(p => p.id !== me.id && !have.some(v => v.id === p.id)).slice(0, 5))).catch(() => {}), 200)
    return () => clearTimeout(h)
  }, [t, have, me.id])
  return <div style={{ marginBottom: 10 }}><input type="search" autoFocus placeholder="Search people" value={t} onChange={e => setT(e.target.value)} />
    {hits.map(p => <button key={p.id} className="prow pick" onClick={() => onPick(p)}><Ava p={p} size={30} /><span><b>{p.name}</b><small>{p.title || p.email}</small></span></button>)}</div>
}
