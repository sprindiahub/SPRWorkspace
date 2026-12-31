import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, ChatItem, fmtClock, fmtDur, fmtSize, Meeting, PersonHit, qs, toLocalInput, User } from '../api'
import { Icon } from '../icons'
import { Ava, Err, isOnline, Modal, toast } from '../ui'

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
const dkey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
const REPEAT: Record<string, string> = { none: 'Does not repeat', daily: 'Every day', weekly: 'Every week', monthly: 'Every month' }
const isLive = (m: Meeting) => { const n = Date.now(); return n >= new Date(m.start_at).getTime() - 10 * 60000 && n <= new Date(m.end_at).getTime() }

function PeoplePicker({ me, value, onChange }: { me: User; value: PersonHit[]; onChange: (p: PersonHit[]) => void }) {
  const [t, setT] = useState(''), [hits, setHits] = useState<PersonHit[]>([])
  useEffect(() => {
    if (t.trim().length < 1) { setHits([]); return }
    const h = setTimeout(() => api.get<{ people: PersonHit[] }>('/people?' + qs({ q: t })).then(r => setHits(r.people.filter(p => p.id !== me.id && !value.some(v => v.id === p.id)).slice(0, 6))).catch(() => {}), 200)
    return () => clearTimeout(h)
  }, [t, value, me.id])
  return <div>
    {value.length > 0 && <div className="chiprow" style={{ marginBottom: 6 }}>{value.map(p => <button key={p.id} type="button" className="fchip on" onClick={() => onChange(value.filter(v => v.id !== p.id))}>{p.name} <Icon n="x" size={12} /></button>)}</div>}
    <input type="search" placeholder="Search people by name, e-mail or department" value={t} onChange={e => setT(e.target.value)} />
    {hits.length > 0 && <div className="pick-list" style={{ maxHeight: 200 }}>{hits.map(p => <button type="button" key={p.id} className="prow pick" onClick={() => { onChange([...value, p]); setT('') }}>
      <Ava p={p} size={30} online={isOnline(p.last_seen || null)} /><span><b>{p.name}</b><small>{[p.title, p.department].filter(Boolean).join(' · ') || p.email}</small></span></button>)}</div>}
  </div>
}

const HOUR = 52
const pad = (n: number) => String(n).padStart(2, '0')
const dstr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const tstr = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
const at = (ds: string, ts: string) => new Date(`${ds}T${ts}`)

function MiniDay({ events, date, from, to }: { events: Meeting[]; date: string; from: Date; to: Date }) {
  const day = events.filter(m => dstr(new Date(m.start_at)) === date)
  const top = (d: Date) => ((d.getHours() * 60 + d.getMinutes()) / 60) * 40
  const first = Math.max(0, Math.min(from.getHours(), 8) - 1)
  return <div className="sched-body" ref={el => { if (el) el.scrollTop = first * 40 }}>
    <div className="sched-in">
      {Array.from({ length: 24 }, (_, h) => <div key={h} className="sched-h" style={{ top: h * 40 }}><span>{h === 0 ? '' : new Date(2000, 0, 1, h).toLocaleTimeString('en-IN', { hour: 'numeric', hour12: true })}</span></div>)}
      {day.map(m => { const s = new Date(m.start_at), e = new Date(m.end_at); return <div key={m.id + m.start_at} className="sched-ev busy" style={{ top: top(s), height: Math.max(18, top(e) - top(s)) }}>{m.title}</div> })}
      <div className="sched-ev sel" style={{ top: top(from), height: Math.max(18, top(to) - top(from)) }} />
    </div>
  </div>
}

function MeetingForm({ me, init, day, events, onClose, onSaved }: { me: User; init?: Meeting; day: Date; events: Meeting[]; onClose: () => void; onSaved: (id: number) => void }) {
  const base = useMemo(() => { const d = new Date(day); if (sameDay(d, new Date())) { const n = new Date(); d.setHours(n.getMinutes() > 30 ? n.getHours() + 1 : n.getHours(), n.getMinutes() > 30 ? 0 : 30, 0, 0) } else d.setHours(10, 0, 0, 0); return d }, [day])
  const s0 = init ? new Date(init.start_at) : base, e0 = init ? new Date(init.end_at) : new Date(base.getTime() + 1800000)
  const [title, setTitle] = useState(init?.title || ''), [desc, setDesc] = useState(init?.description || '')
  const [date, setDate] = useState(dstr(s0)), [st, setSt] = useState(tstr(s0)), [et, setEt] = useState(tstr(e0))
  const [rep, setRep] = useState(init?.recurrence || 'none'), [until, setUntil] = useState(init?.repeat_until ? init.repeat_until.slice(0, 10) : '')
  const [people, setPeople] = useState<PersonHit[]>((init?.attendees || []).filter(a => a.id !== init?.organizer_id) as PersonHit[]), [chatId, setChatId] = useState<string>(init?.chat_id ? String(init.chat_id) : '')
  const [chats, setChats] = useState<ChatItem[]>([]), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [sched, setSched] = useState(true)
  useEffect(() => { api.get<{ chats: ChatItem[] }>('/chats').then(r => setChats(r.chats.filter(c => !c.removed))).catch(() => {}) }, [])
  const from = at(date, st), to = at(date, et)
  const onStart = (v: string) => { setSt(v); const s = at(date, v); if (!isNaN(+s) && at(date, et) <= s) setEt(tstr(new Date(+s + 1800000))) }
  const save = async () => {
    setErr('')
    if (!title.trim()) return setErr('Add a title')
    if (isNaN(+from) || isNaN(+to) || to <= from) return setErr('The end time must be after the start time')
    setBusy(true)
    try {
      const body = {
        title, description: desc, start_at: from.toISOString(), end_at: to.toISOString(), attendee_ids: people.map(p => p.id),
        chat_id: chatId ? +chatId : null, recurrence: rep, repeat_until: rep !== 'none' && until ? new Date(until + 'T23:59').toISOString() : null,
      }
      const r = init ? await api.put<{ meeting: Meeting }>(`/meetings/${init.id}`, body) : await api.post<{ meeting: Meeting }>('/meetings', body)
      toast(init ? 'Event updated' : 'Event saved'); onSaved(r.meeting.id)
    } catch (e: any) { setErr(e.message) } finally { setBusy(false) }
  }
  return <div className="modal-bg" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
    <div className="evmodal">
      <div className="ev-head"><b>{init ? 'Edit event' : 'New event'}</b><button className="icon-btn" aria-label="Close" onClick={onClose}><Icon n="x" size={18} /></button></div>
      <div className="ev-bar">
        <span className="ev-tab on"><Icon n="calendar" size={15} /> Event</span>
        <span className="ev-pill"><i className="pf-dot" style={{ background: '#c4314b' }} /> Busy</span>
        <span className="ev-pill"><Icon n="bell" size={14} /> 15 min before</span>
        <span className="grow" />
        <button className="btn ghost sm" onClick={onClose}>Discard</button>
        <button className="btn sm" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
      <div className="ev-main">
        <div className="ev-form">
          <Err e={err} />
          <input className="ev-title" value={title} onChange={e => setTitle(e.target.value)} placeholder="Add title" autoFocus />
          <div className="ev-row"><Icon n="users" size={18} /><div className="ev-fill"><PeoplePicker me={me} value={people} onChange={setPeople} /></div></div>
          <div className="ev-row"><Icon n="clock" size={18} /><div className="ev-fill ev-when">
            <input type="date" value={date} onChange={e => setDate(e.target.value)} />
            <input type="time" value={st} onChange={e => onStart(e.target.value)} /><span>–</span><input type="time" value={et} onChange={e => setEt(e.target.value)} />
            <button type="button" className="btn ghost sm" onClick={() => setSched(!sched)}><Icon n="grid" size={14} /> Scheduler</button></div></div>
          <div className="ev-row"><Icon n="repeat" size={18} /><div className="ev-fill ev-when">
            <select value={rep} onChange={e => setRep(e.target.value as any)}>{Object.entries(REPEAT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            {rep !== 'none' && <><span>until</span><input type="date" value={until} onChange={e => setUntil(e.target.value)} /></>}</div></div>
          <div className="ev-row"><Icon n="chat" size={18} /><div className="ev-fill"><select value={chatId} onChange={e => setChatId(e.target.value)}><option value="">Share in a chat (optional)</option>{chats.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div></div>
          <div className="ev-row"><Icon n="video" size={18} /><div className="ev-fill ev-meet"><span><b>SPR Workspace meeting</b><small>A join link is added automatically. Everyone invited can join with video and audio.</small></span><i className="sw on" /></div></div>
          <div className="ev-row top"><Icon n="edit" size={18} /><div className="ev-fill"><textarea rows={7} value={desc} onChange={e => setDesc(e.target.value)} placeholder="Type details for this new event" /></div></div>
        </div>
        {sched && <div className="ev-sched"><div className="sched-top"><b>{from.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</b><small>{fmtClock(from.toISOString())} – {fmtClock(to.toISOString())}</small></div>
          <MiniDay events={events} date={date} from={from} to={to} /></div>}
      </div>
    </div>
  </div>
}

function Detail({ id, me, onClose, onEdit, onChanged }: { id: number; me: User; onClose: () => void; onEdit: (m: Meeting) => void; onChanged: () => void }) {
  const nav = useNavigate(), [m, setM] = useState<Meeting | null>(null), [err, setErr] = useState('')
  const load = useCallback(() => api.get<{ meeting: Meeting }>(`/meetings/${id}`).then(r => setM(r.meeting)).catch(e => setErr(e.message)), [id])
  useEffect(() => { load() }, [load])
  if (err) return <Modal title="Meeting" onClose={onClose}><Err e={err} /></Modal>
  if (!m) return <Modal title="Meeting" onClose={onClose}>Loading…</Modal>
  const mine = m.organizer_id === me.id || me.role === 'superadmin'
  const mineResp = m.attendees?.find(a => a.id === me.id)?.response
  const respond = (response: string) => api.post(`/meetings/${id}/respond`, { response }).then(() => { load(); onChanged() }).catch(e => toast(e.message))
  const cancel = () => confirm('Cancel this meeting for everyone? Invitees are notified.') && api.del(`/meetings/${id}`).then(() => { toast('Meeting cancelled'); onChanged(); onClose() }).catch(e => toast(e.message))
  const tok = encodeURIComponent(localStorage.getItem('spr_ws_token') || '')
  const link = `${location.origin}/meet/${m.id}`
  const ics = () => fetch(`/api/meetings/${m.id}/ics`, { headers: { Authorization: 'Bearer ' + localStorage.getItem('spr_ws_token') } }).then(r => r.blob()).then(b => { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'meeting.ics'; a.click() }).catch(() => toast('Could not download'))
  return <Modal title={m.title} onClose={onClose}>
    <div className="mdetail">
      <p className="muted"><Icon n="calendar" size={15} /> {new Date(m.start_at).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })} · {fmtClock(m.start_at)} – {fmtClock(m.end_at)}</p>
      {m.recurrence !== 'none' && <p className="muted"><Icon n="repeat" size={15} /> {REPEAT[m.recurrence]}</p>}
      <p className="muted">Organised by <b>{m.organizer_name}</b>{m.chat_name ? ` · shared in ${m.chat_name}` : ''}</p>
      {m.description && <p style={{ whiteSpace: 'pre-wrap' }}>{m.description}</p>}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn" onClick={() => nav('/meet/' + m.id)}><Icon n="video" size={16} /> {isLive(m) ? 'Join now' : 'Open meeting room'}</button>
        <button className="btn ghost" onClick={() => navigator.clipboard?.writeText(link).then(() => toast('Link copied'))}><Icon n="copy" size={16} /> Copy link</button>
        <button className="btn ghost" onClick={ics}><Icon n="download" size={16} /> Add to calendar</button>
      </div>
      {m.organizer_id !== me.id && mineResp && <div className="row" style={{ gap: 8, marginTop: 10 }}>
        <span className="muted">Your response:</span>
        <button className={'fchip' + (mineResp === 'accepted' ? ' on' : '')} onClick={() => respond('accepted')}>Accept</button>
        <button className={'fchip' + (mineResp === 'declined' ? ' on' : '')} onClick={() => respond('declined')}>Decline</button></div>}
      <h4 style={{ margin: '16px 0 6px' }}>People ({m.attendees?.length ?? 0})</h4>
      <div className="plist">{m.attendees?.map(a => <div key={a.id} className="prow"><Ava p={a} size={30} /><span><b>{a.name}{a.id === m.organizer_id && ' · organiser'}</b><small>{a.title || 'User'}</small></span>
        <span className="pill">{a.id === m.organizer_id ? 'Organiser' : a.response}</span></div>)}</div>
      {!!m.recordings?.length && <><h4 style={{ margin: '16px 0 6px' }}>Recordings</h4>
        {m.recordings.map(r => <div key={r.id} className="prow"><Icon n="record" size={18} /><span><b>{new Date(r.created_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</b><small>{r.seconds ? fmtDur(r.seconds) : ''} {r.size ? '· ' + fmtSize(r.size) : ''} · by {r.by_name}</small></span>
          <button className="icon-btn" aria-label="Download recording" onClick={() => window.open(`/api/recordings/${r.id}/file?dl=1&t=${tok}`)}><Icon n="download" size={17} /></button>
          {mine && <button className="icon-btn" aria-label="Delete recording" onClick={() => confirm('Delete this recording?') && api.del(`/recordings/${r.id}`).then(load).catch(e => toast(e.message))}><Icon n="trash" size={17} /></button>}</div>)}</>}
      {mine && <div className="row" style={{ gap: 8, marginTop: 16, justifyContent: 'flex-end' }}>
        <button className="btn ghost" onClick={() => onEdit(m)}><Icon n="edit" size={16} /> Edit</button>
        <button className="btn danger" onClick={cancel}>Cancel meeting</button></div>}
    </div>
  </Modal>
}

type View = 'work' | 'week' | 'day'
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x }
const mondayOf = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x }
const hourLabel = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString('en-IN', { hour: 'numeric', hour12: true })

export default function CalendarPage({ me }: { me: User }) {
  const nav = useNavigate(), { id } = useParams()
  const narrow = typeof window !== 'undefined' && window.innerWidth < 769
  const [anchor, setAnchor] = useState(new Date()), [view, setView] = useState<View>(narrow ? 'day' : 'work'), [side, setSide] = useState(!narrow)
  const [list, setList] = useState<Meeting[]>([]), [form, setForm] = useState<{ init?: Meeting; day?: Date } | null>(null), [openId, setOpenId] = useState<number | null>(id ? +id : null)
  const [showCal, setShowCal] = useState(true), [menu, setMenu] = useState<'' | 'view' | 'new'>(''), [now, setNow] = useState(new Date()), [mini, setMini] = useState(() => new Date())
  const range = useMemo(() => {
    const first = new Date(mini.getFullYear(), mini.getMonth(), 1); first.setDate(first.getDate() - ((first.getDay() + 6) % 7))
    const ws = mondayOf(anchor); const lo = ws < first ? ws : first
    const hi = addDays(first, 42), we = addDays(ws, 7)
    return { first, lo, hi: we > hi ? we : hi }
  }, [mini, anchor])
  const load = useCallback(() => api.get<{ meetings: Meeting[] }>('/meetings?' + qs({ from: range.lo.toISOString(), to: range.hi.toISOString() })).then(r => setList(r.meetings)).catch(() => {}), [range])
  useEffect(() => { load(); const t = setInterval(() => { if (!document.hidden) load() }, 30000); return () => clearInterval(t) }, [load])
  useEffect(() => { if (id) setOpenId(+id) }, [id])
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(t) }, [])
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => { if (body.current) body.current.scrollTop = Math.max(0, (new Date().getHours() - 2)) * HOUR }, [])
  const go = (d: Date) => { setAnchor(d); setMini(d) }
  const days = useMemo(() => { if (view === 'day') return [new Date(anchor)]; const m = mondayOf(anchor); return Array.from({ length: view === 'work' ? 5 : 7 }, (_, i) => addDays(m, i)) }, [anchor, view])
  const step = (n: number) => go(addDays(anchor, view === 'day' ? n : 7 * n))
  const label = days.length === 1 ? days[0].toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    : `${days[0].toLocaleDateString('en-IN', { month: 'long', day: 'numeric' })} – ${days[days.length - 1].toLocaleDateString('en-IN', { month: days[0].getMonth() === days[days.length - 1].getMonth() ? undefined : 'long', day: 'numeric', year: 'numeric' })}`
  const shown = showCal ? list : []
  const byDay = useMemo(() => { const mp = new Map<string, Meeting[]>(); shown.forEach(m => { const k = dkey(new Date(m.start_at)); mp.set(k, [...(mp.get(k) || []), m]) }); return mp }, [shown])
  const meetNow = async () => { try { const r = await api.post<{ meeting: Meeting }>('/meetings/instant', {}); nav('/meet/' + r.meeting.id) } catch (e: any) { toast(e.message) } }
  const closeDetail = () => { setOpenId(null); if (id) nav('/calendar') }
  const cells = Array.from({ length: 42 }, (_, i) => addDays(range.first, i)), wk = mondayOf(anchor), wkEnd = addDays(wk, 7)
  const laid = (arr: Meeting[]) => {  // simple lane layout for overlapping events
    const ev = arr.filter(m => !m.instant).map(m => ({ m, s: +new Date(m.start_at), e: +new Date(m.end_at), lane: 0, lanes: 1 })).sort((a, b) => a.s - b.s)
    const groups: typeof ev[] = []
    ev.forEach(x => { const g = groups[groups.length - 1]; if (g && x.s < Math.max(...g.map(y => y.e))) g.push(x); else groups.push([x]) })
    groups.forEach(g => { const ends: number[] = []; g.forEach(x => { let l = ends.findIndex(e => e <= x.s); if (l < 0) { l = ends.length; ends.push(0) } ends[l] = x.e; x.lane = l }); g.forEach(x => { x.lanes = ends.length }) })
    return ev
  }
  const slotClick = (d: Date, e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('.wk-ev')) return
    const r = e.currentTarget.getBoundingClientRect(), mins = Math.floor(((e.clientY - r.top) / HOUR) * 2) * 30, x = new Date(d); x.setHours(0, mins, 0, 0)
    setForm({ day: x })
  }
  const nowTop = (now.getHours() * 60 + now.getMinutes()) / 60 * HOUR
  return <div className="cal2">
    {side && <aside className="cal2-side">
      <h2>Calendar</h2>
      <div className="mini">
        <div className="mini-head"><b>{mini.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</b>
          <button className="icon-btn" aria-label="Previous month" onClick={() => setMini(new Date(mini.getFullYear(), mini.getMonth() - 1, 1))}><Icon n="chevron" size={16} style={{ transform: 'rotate(180deg)' }} /></button>
          <button className="icon-btn" aria-label="Next month" onClick={() => setMini(new Date(mini.getFullYear(), mini.getMonth() + 1, 1))}><Icon n="chevron" size={16} /></button></div>
        <div className="mini-dow">{['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => <span key={i}>{d}</span>)}</div>
        <div className="mini-cells">{cells.map(d => <button key={d.toISOString()} className={(d.getMonth() !== mini.getMonth() ? 'out ' : '') + (sameDay(d, now) ? 'today ' : '') + (d >= wk && d < wkEnd ? 'inwk ' : '') + (byDay.has(dkey(d)) ? 'has' : '')} onClick={() => setAnchor(d)}>{d.getDate()}</button>)}</div>
      </div>
      <button className="cal2-link" onClick={() => toast('Your SPR Workspace calendar is the only one connected')}><Icon n="plus" size={16} /> Add calendar</button>
      <div className="cal2-sec"><Icon n="chevdown" size={14} /> My calendars</div>
      <label className="cal2-chk"><input type="checkbox" checked={showCal} onChange={e => setShowCal(e.target.checked)} /> Calendar</label>
      <button className="cal2-link sm" onClick={() => setShowCal(true)}>Show all</button>
    </aside>}
    <section className="cal2-main">
      <div className="cal2-bar">
        <button className="icon-btn" aria-label="Toggle sidebar" onClick={() => setSide(!side)}><Icon n="list" size={18} /></button>
        <button className="btn ghost sm" onClick={() => go(new Date())}><Icon n="calendar" size={14} /> Today</button>
        <button className="icon-btn" aria-label="Previous" onClick={() => step(-1)}><Icon n="chevron" size={16} style={{ transform: 'rotate(180deg)' }} /></button>
        <button className="icon-btn" aria-label="Next" onClick={() => step(1)}><Icon n="chevron" size={16} /></button>
        <b className="cal2-range">{label}</b>
        <span className="grow" />
        <div className="pop-wrap"><button className="btn ghost sm" onClick={() => setMenu(menu === 'view' ? '' : 'view')}>{view === 'work' ? 'Work week' : view === 'week' ? 'Week' : 'Day'} <Icon n="chevdown" size={13} /></button>
          {menu === 'view' && <div className="pop" onMouseLeave={() => setMenu('')}>{(['day', 'work', 'week'] as View[]).map(v => <button key={v} onClick={() => { setView(v); setMenu('') }} className={view === v ? 'on' : ''}>{v === 'work' ? 'Work week' : v === 'week' ? 'Week' : 'Day'}</button>)}</div>}</div>
        <button className="btn ghost sm" onClick={meetNow}><Icon n="video" size={14} /> Meet now</button>
        <div className="pop-wrap"><div className="btn sm split"><button onClick={() => setForm({ day: anchor })}><Icon n="plus" size={14} /> New</button><button aria-label="More" onClick={() => setMenu(menu === 'new' ? '' : 'new')}><Icon n="chevdown" size={13} /></button></div>
          {menu === 'new' && <div className="pop right" onMouseLeave={() => setMenu('')}><button onClick={() => { setMenu(''); setForm({ day: anchor }) }}><Icon n="calendar" size={15} /> New event</button><button onClick={() => { setMenu(''); meetNow() }}><Icon n="video" size={15} /> Meet now</button></div>}</div>
      </div>
      <div className="wk">
        <div className="wk-head"><span className="wk-gut" />{days.map(d => <div key={d.toISOString()} className={'wk-dh' + (sameDay(d, now) ? ' today' : '')}><b>{d.getDate()}</b><small>{d.toLocaleDateString('en-IN', { weekday: 'long' })}</small></div>)}</div>
        <div className="wk-body" ref={body}>
          <div className="wk-grid" style={{ height: 24 * HOUR }}>
            <div className="wk-gut">{Array.from({ length: 24 }, (_, h) => <span key={h} style={{ top: h * HOUR }}>{h ? hourLabel(h) : ''}</span>)}</div>
            {days.map(d => <div key={d.toISOString()} className={'wk-col' + (sameDay(d, now) ? ' today' : '')} onDoubleClick={e => slotClick(d, e)}>
              {Array.from({ length: 24 }, (_, h) => <i key={h} className="wk-line" style={{ top: h * HOUR }} />)}
              {Array.from({ length: 24 }, (_, h) => <i key={'h' + h} className="wk-half" style={{ top: h * HOUR + HOUR / 2 }} />)}
              {laid(byDay.get(dkey(d)) || []).map(({ m, s, e, lane, lanes }) => { const sd = new Date(s), ed = new Date(e); const top = (sd.getHours() * 60 + sd.getMinutes()) / 60 * HOUR, h = Math.max(22, (e - s) / 3600000 * HOUR - 2)
                return <button key={m.id + m.start_at} className={'wk-ev' + (isLive(m) ? ' live' : '') + (m.my_response === 'pending' ? ' tent' : '')} style={{ top, height: h, left: `calc(${(lane / lanes) * 100}% + 2px)`, width: `calc(${100 / lanes}% - 4px)` }} onClick={() => setOpenId(m.id)}>
                  <b>{m.title}</b>{h > 34 && <small>{fmtClock(sd.toISOString())} – {fmtClock(ed.toISOString())}</small>}{h > 52 && <small>{m.organizer_name}</small>}</button> })}
              {sameDay(d, now) && <div className="wk-now" style={{ top: nowTop }}><i /></div>}
            </div>)}
          </div>
        </div>
      </div>
    </section>
    {openId && <Detail id={openId} me={me} onClose={closeDetail} onChanged={load} onEdit={m => { closeDetail(); setForm({ init: m }) }} />}
    {form && <MeetingForm me={me} init={form.init} day={form.day || anchor} events={list} onClose={() => setForm(null)} onSaved={() => { setForm(null); load() }} />}
  </div>
}
