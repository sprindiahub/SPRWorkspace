import { useCallback, useEffect, useMemo, useState } from 'react'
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

function MeetingForm({ me, init, day, onClose, onSaved }: { me: User; init?: Meeting; day: Date; onClose: () => void; onSaved: (id: number) => void }) {
  const base = useMemo(() => { const d = new Date(day); const n = new Date(); d.setHours(n.getHours() + 1, 0, 0, 0); return d }, [day])
  const [title, setTitle] = useState(init?.title || ''), [desc, setDesc] = useState(init?.description || '')
  const [start, setStart] = useState(toLocalInput(init ? new Date(init.start_at) : base)), [end, setEnd] = useState(toLocalInput(init ? new Date(init.end_at) : new Date(base.getTime() + 3600000)))
  const [rep, setRep] = useState(init?.recurrence || 'none'), [until, setUntil] = useState(init?.repeat_until ? init.repeat_until.slice(0, 10) : '')
  const [people, setPeople] = useState<PersonHit[]>((init?.attendees || []).filter(a => a.id !== init?.organizer_id) as PersonHit[]), [chatId, setChatId] = useState<string>(init?.chat_id ? String(init.chat_id) : '')
  const [chats, setChats] = useState<ChatItem[]>([]), [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  useEffect(() => { api.get<{ chats: ChatItem[] }>('/chats').then(r => setChats(r.chats.filter(c => !c.removed))).catch(() => {}) }, [])
  const save = async () => {
    setErr('')
    if (!title.trim()) return setErr('Give the meeting a title')
    setBusy(true)
    try {
      const body = {
        title, description: desc, start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString(), attendee_ids: people.map(p => p.id),
        chat_id: chatId ? +chatId : null, recurrence: rep, repeat_until: rep !== 'none' && until ? new Date(until + 'T23:59').toISOString() : null,
      }
      const r = init ? await api.put<{ meeting: Meeting }>(`/meetings/${init.id}`, body) : await api.post<{ meeting: Meeting }>('/meetings', body)
      toast(init ? 'Meeting updated' : 'Meeting scheduled'); onSaved(r.meeting.id)
    } catch (e: any) { setErr(e.message) } finally { setBusy(false) }
  }
  return <Modal title={init ? 'Edit meeting' : 'Schedule a meeting'} onClose={onClose}>
    <Err e={err} />
    <label>Title<input value={title} onChange={e => setTitle(e.target.value)} placeholder="Weekly review" autoFocus /></label>
    <div className="grid2">
      <label>Starts<input type="datetime-local" value={start} onChange={e => { setStart(e.target.value); const s = new Date(e.target.value); if (!isNaN(+s) && new Date(end) <= s) setEnd(toLocalInput(new Date(+s + 3600000))) }} /></label>
      <label>Ends<input type="datetime-local" value={end} onChange={e => setEnd(e.target.value)} /></label>
    </div>
    <div className="grid2">
      <label>Repeat<select value={rep} onChange={e => setRep(e.target.value as any)}>{Object.entries(REPEAT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      {rep !== 'none' && <label>Repeat until<input type="date" value={until} onChange={e => setUntil(e.target.value)} /></label>}
    </div>
    <label>People to invite</label>
    <PeoplePicker me={me} value={people} onChange={setPeople} />
    <label>Share in a chat (invites its members and posts the join link)
      <select value={chatId} onChange={e => setChatId(e.target.value)}><option value="">Do not share in a chat</option>{chats.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
    <label>Details<textarea rows={3} value={desc} onChange={e => setDesc(e.target.value)} placeholder="Agenda, links, notes" /></label>
    <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={busy} onClick={save}>{init ? 'Save changes' : 'Schedule'}</button></div>
  </Modal>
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

export default function CalendarPage({ me }: { me: User }) {
  const nav = useNavigate(), { id } = useParams()
  const [month, setMonth] = useState(() => { const d = new Date(); d.setDate(1); d.setHours(0, 0, 0, 0); return d })
  const [sel, setSel] = useState(new Date()), [list, setList] = useState<Meeting[]>([]), [form, setForm] = useState<{ init?: Meeting } | null>(null), [openId, setOpenId] = useState<number | null>(id ? +id : null)
  const range = useMemo(() => {
    const first = new Date(month); const off = (first.getDay() + 6) % 7; first.setDate(first.getDate() - off)
    const last = new Date(first); last.setDate(last.getDate() + 42); return { first, last }
  }, [month])
  const load = useCallback(() => api.get<{ meetings: Meeting[] }>('/meetings?' + qs({ from: range.first.toISOString(), to: range.last.toISOString() })).then(r => setList(r.meetings)).catch(() => {}), [range])
  useEffect(() => { load(); const t = setInterval(() => { if (!document.hidden) load() }, 30000); return () => clearInterval(t) }, [load])
  useEffect(() => { if (id) setOpenId(+id) }, [id])

  const byDay = useMemo(() => { const mp = new Map<string, Meeting[]>(); list.forEach(m => { const k = dkey(new Date(m.start_at)); mp.set(k, [...(mp.get(k) || []), m]) }); return mp }, [list])
  const cells = Array.from({ length: 42 }, (_, i) => { const d = new Date(range.first); d.setDate(d.getDate() + i); return d })
  const today = new Date(), dayList = byDay.get(dkey(sel)) || []
  const upcoming = list.filter(m => new Date(m.end_at).getTime() >= Date.now()).slice(0, 4)
  const meetNow = async () => { try { const r = await api.post<{ meeting: Meeting }>('/meetings/instant', {}); nav('/meet/' + r.meeting.id) } catch (e: any) { toast(e.message) } }
  const shift = (n: number) => { const d = new Date(month); d.setMonth(d.getMonth() + n); setMonth(d) }
  const closeDetail = () => { setOpenId(null); if (id) nav('/calendar') }

  return <div className="page cal">
    <div className="page-head"><div><h1>Calendar</h1><p className="muted">Schedule meetings, invite people and join with one click.</p></div>
      <div className="row" style={{ gap: 8 }}><button className="btn ghost" onClick={meetNow}><Icon n="video" size={16} /> Meet now</button>
        <button className="btn" onClick={() => setForm({})}><Icon n="plus" size={16} /> New meeting</button></div></div>
    {upcoming.length > 0 && <div className="cal-up">{upcoming.map(m => <button key={m.id + m.start_at} className={'card upc' + (isLive(m) ? ' live' : '')} onClick={() => setOpenId(m.id)}>
      <small>{isLive(m) ? 'Happening now' : new Date(m.start_at).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })} · {fmtClock(m.start_at)}</small><b>{m.title}</b><small>{m.organizer_name}</small></button>)}</div>}
    <div className="cal-wrap">
      <div className="card cal-grid">
        <div className="cal-nav"><button className="icon-btn" aria-label="Previous month" onClick={() => shift(-1)}><Icon n="back" /></button>
          <b>{month.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</b>
          <button className="icon-btn" aria-label="Next month" onClick={() => shift(1)} style={{ transform: 'scaleX(-1)' }}><Icon n="back" /></button>
          <button className="btn ghost sm" onClick={() => { const d = new Date(); setSel(d); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)) }}>Today</button></div>
        <div className="cal-dow">{DAYS.map(d => <span key={d}>{d}</span>)}</div>
        <div className="cal-cells">{cells.map(d => { const n = (byDay.get(dkey(d)) || []).length
          return <button key={d.toISOString()} className={'cal-cell' + (d.getMonth() !== month.getMonth() ? ' out' : '') + (sameDay(d, today) ? ' today' : '') + (sameDay(d, sel) ? ' sel' : '')} onClick={() => setSel(d)} onDoubleClick={() => setForm({})}>
            <span>{d.getDate()}</span>{n > 0 && <i>{Array.from({ length: Math.min(n, 3) }).map((_, k) => <em key={k} />)}</i>}</button> })}</div>
      </div>
      <div className="card cal-day">
        <div className="row" style={{ justifyContent: 'space-between' }}><b>{sel.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</b>
          <button className="icon-btn" aria-label="Schedule on this day" onClick={() => setForm({})}><Icon n="plus" /></button></div>
        {!dayList.length && <div className="empty">Nothing scheduled.<br />Use + to add a meeting.</div>}
        {dayList.map(m => <button key={m.id + m.start_at} className={'mrow' + (isLive(m) ? ' live' : '')} onClick={() => setOpenId(m.id)}>
          <span className="mt">{fmtClock(m.start_at)}<small>{fmtClock(m.end_at)}</small></span>
          <span className="mi"><b>{m.title}</b><small>{m.organizer_name} · {m.attendee_count ?? 1} {m.attendee_count === 1 ? 'person' : 'people'}{m.recurrence !== 'none' ? ' · repeats' : ''}</small></span>
          {m.my_response === 'pending' && <span className="pill">Invited</span>}
          {isLive(m) && <span className="btn sm" onClick={e => { e.stopPropagation(); nav('/meet/' + m.id) }}>Join</span>}</button>)}
      </div>
    </div>
    {openId && <Detail id={openId} me={me} onClose={closeDetail} onChanged={load} onEdit={m => { closeDetail(); setForm({ init: m }) }} />}
    {form && <MeetingForm me={me} init={form.init} day={sel} onClose={() => setForm(null)} onSaved={() => { setForm(null); load() }} />}
  </div>
}
