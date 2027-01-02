import { useCallback, useEffect, useState } from 'react'
import { api, ChatItem, chatPath, fmtDay, fmtTime, Msg, Person, PersonHit, plain, qs, User } from '../api'
import { Icon } from '../icons'
import { Ava, Err, Modal, toast } from '../ui'

const snippet = (m: Msg) => plain(m.body) || m.file?.name || 'Message'

/* ------------------------------------------------ forward */
export function ForwardDialog({ m, me, onClose }: { m: Msg; me: User; onClose: () => void }) {
  const [chats, setChats] = useState<ChatItem[]>([]), [people, setPeople] = useState<PersonHit[]>([])
  const [t, setT] = useState(''), [note, setNote] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState('')
  const [sel, setSel] = useState<{ k: string; name: string }[]>([])
  useEffect(() => { api.get<{ chats: ChatItem[] }>('/chats').then(r => setChats(r.chats.filter(c => !c.removed))).catch(() => {}) }, [])
  useEffect(() => {
    if (!t.trim()) { setPeople([]); return }
    const h = setTimeout(() => api.get<{ people: PersonHit[] }>('/people?' + qs({ q: t.trim(), limit: 12 })).then(r => setPeople(r.people.filter(p => p.id !== me.id))).catch(() => {}), 200)
    return () => clearTimeout(h)
  }, [t, me.id])
  const q = t.trim().toLowerCase()
  const shown = chats.filter(c => c.name.toLowerCase().includes(q)).slice(0, 20)
  const known = new Set(chats.filter(c => c.kind === 'direct').map(c => (c.other as any)?.id))
  const fresh = people.filter(p => !known.has(p.id))
  const on = (k: string) => sel.some(s => s.k === k)
  const flip = (k: string, name: string) => setSel(s => s.some(x => x.k === k) ? s.filter(x => x.k !== k) : s.length >= 10 ? (toast('You can forward to 10 places at a time'), s) : [...s, { k, name }])
  const go = async () => {
    setBusy(true); setErr('')
    const ids = (p: string) => sel.filter(s => s.k[0] === p).map(s => +s.k.slice(1))
    try { const r = await api.post<{ sent: number }>(`/messages/${m.id}/forward`, { chat_ids: ids('c'), user_ids: ids('u'), note: note.trim() }); toast(r.sent === 1 ? `Forwarded to ${sel[0].name}` : `Forwarded to ${r.sent} chats`); window.dispatchEvent(new Event('chats-changed')); onClose() }
    catch (e: any) { setErr(e.message); setBusy(false) }
  }
  return <Modal title="Forward message" onClose={onClose}>
    <Err e={err} />
    <div className="fw-q"><b>{m.user_name}</b><span>{snippet(m)}</span></div>
    {sel.length > 0 && <div className="fw-sel">{sel.map(s => <button key={s.k} onClick={() => flip(s.k, s.name)} aria-label={'Remove ' + s.name}>{s.name}<Icon n="x" size={13} /></button>)}</div>}
    <input type="search" placeholder="Search for a person, group or channel" value={t} onChange={e => setT(e.target.value)} autoFocus />
    <div className="pick-list">
      {shown.map(c => <button key={c.id} className={'prow pick' + (on('c' + c.id) ? ' on' : '')} onClick={() => flip('c' + c.id, c.name)}>
        {c.other ? <Ava p={c.other as any} size={34} /> : <span className="ava gbadge" style={{ width: 34, height: 34 }}><Icon n={c.kind === 'channel' ? 'hash' : 'users'} size={17} /></span>}
        <span><b>{c.name}</b><small>{c.kind === 'channel' ? 'Channel' : c.kind === 'group' ? 'Group chat' : (c.other as any)?.title || 'Chat'}</small></span>{on('c' + c.id) && <Icon n="check" size={18} />}</button>)}
      {fresh.map(p => <button key={'u' + p.id} className={'prow pick' + (on('u' + p.id) ? ' on' : '')} onClick={() => flip('u' + p.id, p.name)}>
        <Ava p={p} size={34} /><span><b>{p.name}</b><small>{p.title || 'User'}</small></span>{on('u' + p.id) && <Icon n="check" size={18} />}</button>)}
      {!shown.length && !fresh.length && <div className="empty">No one found.</div>}
    </div>
    <input placeholder="Add a message (optional)" maxLength={1000} value={note} onChange={e => setNote(e.target.value)} />
    <div className="modal-foot"><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={!sel.length || busy} onClick={go}>{busy ? 'Forwarding…' : 'Forward'}</button></div>
  </Modal>
}

/* ------------------------------------------------ polls */
export function PollDialog({ chatId, onClose, onDone }: { chatId: number; onClose: () => void; onDone: (m: Msg) => void }) {
  const [q, setQ] = useState(''), [opts, setOpts] = useState(['', '']), [multi, setMulti] = useState(false), [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  const ok = opts.map(o => o.trim()).filter(Boolean)
  const go = async () => {
    setBusy(true); setErr('')
    try { const r = await api.post<{ message: Msg }>(`/chats/${chatId}/polls`, { question: q.trim(), options: ok, multi }); onDone(r.message); onClose() }
    catch (e: any) { setErr(e.message); setBusy(false) }
  }
  return <Modal title="Create a poll" onClose={onClose}>
    <Err e={err} />
    <label>Question<input value={q} maxLength={300} placeholder="What do you want to ask?" onChange={e => setQ(e.target.value)} autoFocus /></label>
    <div className="po-opts">{opts.map((o, i) => <div key={i} className="row" style={{ gap: 6 }}>
      <input value={o} maxLength={120} aria-label={`Option ${i + 1}`} placeholder={`Option ${i + 1}`} onChange={e => setOpts(a => a.map((x, j) => j === i ? e.target.value : x))} />
      {opts.length > 2 && <button className="icon-btn" aria-label={`Remove option ${i + 1}`} onClick={() => setOpts(a => a.filter((_, j) => j !== i))}><Icon n="x" size={16} /></button>}</div>)}
      {opts.length < 10 && <button className="btn ghost sm" onClick={() => setOpts(a => [...a, ''])}><Icon n="plus" size={14} /> Add option</button>}</div>
    <label className="chk"><input type="checkbox" checked={multi} onChange={e => setMulti(e.target.checked)} /> People can choose more than one option</label>
    <div className="modal-foot"><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={!q.trim() || ok.length < 2 || busy} onClick={go}>Send poll</button></div>
  </Modal>
}

export function PollCard({ m, me, canPost, people, onChange }: { m: Msg; me: User; canPost: boolean; people: Person[]; onChange: () => void }) {
  const p = m.poll!, [who, setWho] = useState(false)
  const voters = new Set(p.options.flatMap(o => o.votes)), top = Math.max(1, voters.size)
  const nameOf = (id: number) => id === me.id ? 'You' : people.find(x => x.id === id)?.name || 'Former member'
  const act = (path: string, body?: any) => api.post(`/messages/${m.id}/${path}`, body).then(onChange).catch(e => toast(e.message))
  return <div className="poll" onClick={e => e.stopPropagation()}>
    <div className="poll-q"><Icon n="poll" size={17} /><b>{m.body}</b></div>
    <small className="mute">{p.closed ? 'Poll closed' : p.multi ? 'Choose one or more' : 'Choose one'}</small>
    {p.options.map((o, i) => {
      const mine = o.votes.includes(me.id), pc = Math.round(o.votes.length / top * 100)
      return <div key={i}><button className={'poll-o' + (mine ? ' on' : '')} disabled={!canPost || !!p.closed} aria-pressed={mine} onClick={() => act('vote', { option: i })}>
        <i style={{ width: (voters.size ? pc : 0) + '%' }} /><span className={'poll-c' + (p.multi ? ' sq' : '')}>{mine && <Icon n="check" size={11} />}</span><span className="grow">{o.text}</span><em>{o.votes.length}</em></button>
        {who && o.votes.length > 0 && <small className="poll-w">{o.votes.map(nameOf).join(', ')}</small>}</div>
    })}
    <div className="poll-f"><span>{voters.size === 1 ? '1 person voted' : `${voters.size} people voted`}</span>
      {voters.size > 0 && <button onClick={() => setWho(!who)}>{who ? 'Hide names' : 'See who voted'}</button>}
      {m.user_id === me.id && !p.closed && canPost && <button onClick={() => confirm('Close this poll? No one can vote after that.') && act('close-poll')}>Close poll</button>}</div>
  </div>
}

/* ------------------------------------------------ send later */
const pad = (n: number) => String(n).padStart(2, '0')
const localVal = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
const at9 = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(9, 0, 0, 0); return d }
const when = (d: Date | string) => { const s = typeof d === 'string' ? d : d.toISOString(); return `${fmtDay(s)}, ${fmtTime(s)}` }

export function LaterDialog({ chatId, body, onClose, onDone }: { chatId: number; body: string; onClose: () => void; onDone: () => void }) {
  const hour = new Date(Date.now() + 3600000), toMon = ((8 - new Date().getDay()) % 7) || 7
  const picks: [string, Date][] = [['In one hour', hour], ['Tomorrow morning', at9(1)], ...(toMon > 1 ? [['Monday morning', at9(toMon)] as [string, Date]] : [])]
  const [v, setV] = useState(localVal(at9(1))), [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  const go = async (d: Date) => {
    if (isNaN(d.getTime()) || d.getTime() < Date.now()) return setErr('Choose a time in the future')
    setBusy(true); setErr('')
    try { await api.post(`/chats/${chatId}/later`, { body, send_at: d.toISOString() }); toast('Message will be sent ' + when(d)); onDone(); onClose() }
    catch (e: any) { setErr(e.message); setBusy(false) }
  }
  return <Modal title="Send later" onClose={onClose}>
    <Err e={err} />
    <div className="fw-q"><span>{body}</span></div>
    <div className="lt-picks">{picks.map(([l, d]) => <button key={l} disabled={busy} onClick={() => go(d)}><Icon n="clock" size={17} /><b>{l}</b><small>{when(d)}</small></button>)}</div>
    <label>Or pick a date and time<input type="datetime-local" value={v} min={localVal(new Date())} onChange={e => setV(e.target.value)} /></label>
    <div className="modal-foot"><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={busy || !v} onClick={() => go(new Date(v))}>Schedule message</button></div>
  </Modal>
}

export type Later = { id: number; body: string; send_at: string }
export function LaterBar({ items, onChange, onEdit }: { items: Later[]; onChange: () => void; onEdit: (body: string) => void }) {
  const [open, setOpen] = useState(false)
  if (!items.length) return null
  const drop = (i: Later, edit: boolean) => api.del(`/later/${i.id}`).then(() => { onChange(); edit ? onEdit(i.body) : toast('Scheduled message deleted') }).catch(e => toast(e.message))
  return <div className="later"><button className="later-h" aria-expanded={open} onClick={() => setOpen(!open)}><Icon n="clock" size={15} /><span className="grow">{items.length === 1 ? `1 message will be sent ${when(items[0].send_at)}` : `${items.length} scheduled messages`}</span><Icon n={open ? 'chevdown' : 'chevron'} size={14} /></button>
    {open && items.map(i => <div key={i.id} className="later-i"><span className="grow"><b>{plain(i.body)}</b><small>{when(i.send_at)}</small></span>
      <button className="icon-btn" title="Edit" aria-label="Edit scheduled message" onClick={() => drop(i, true)}><Icon n="edit" size={15} /></button>
      <button className="icon-btn" title="Delete" aria-label="Delete scheduled message" onClick={() => drop(i, false)}><Icon n="trash" size={15} /></button></div>)}</div>
}

/* ------------------------------------------------ pinned and saved messages */
export function PinBar({ pins, onJump, onUnpin, canPost }: { pins: Msg[]; onJump: (id: number) => void; onUnpin: (m: Msg) => void; canPost: boolean }) {
  const [open, setOpen] = useState(false)
  if (!pins.length) return null
  const line = (m: Msg, one: boolean) => <div key={m.id} className="pin-i"><button className="pin-go" onClick={() => onJump(m.id)}>{one && <Icon n="pin" size={15} />}<b>{m.user_name}</b><span>{snippet(m)}</span></button>
    {one && pins.length > 1 && <button className="btn ghost sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : `See all ${pins.length}`}</button>}
    {canPost && <button className="icon-btn" title="Unpin" aria-label="Unpin message" onClick={() => onUnpin(m)}><Icon n="x" size={15} /></button>}</div>
  return <div className="pinbar">{line(pins[0], true)}{open && pins.slice(1).map(m => line(m, false))}</div>
}

export function SavedDialog({ onClose, go }: { onClose: () => void; go: (path: string) => void }) {
  const [list, setList] = useState<Msg[] | null>(null)
  const load = useCallback(() => api.get<{ messages: Msg[] }>('/saved').then(r => setList(r.messages)).catch(e => { toast(e.message); setList([]) }), [])
  useEffect(() => { load() }, [load])
  return <Modal title="Saved messages" onClose={onClose} wide>
    {!list ? <div className="empty">Loading…</div> : !list.length ? <div className="empty">Nothing saved yet. Open the menu on any message and choose Save to keep it here.</div> :
      <div className="saved">{list.map(m => <div key={m.id} className="saved-i">
        <button onClick={() => { onClose(); go(chatPath({ id: m.chat_id, kind: m.chat_kind || 'group' }, m.id)) }}><Ava p={{ id: m.user_id, name: m.user_name, pastel_color: m.user_color }} size={34} />
          <span><b>{m.user_name}<small>{fmtDay(m.created_at)}, {fmtTime(m.created_at)}</small></b><span className="saved-b">{snippet(m)}</span><small>in {m.chat_name}</small></span></button>
        <button className="icon-btn" title="Remove from saved" aria-label="Remove from saved" onClick={() => api.put(`/messages/${m.id}/save`, { on: false }).then(load).catch(e => toast(e.message))}><Icon n="x" size={16} /></button></div>)}</div>}
  </Modal>
}

export const TypingLine = ({ names }: { names: string[] }) => <div className={'typing' + (names.length ? ' on' : '')} aria-live="polite">{names.length > 0 && <><i /><i /><i /><span>{names.length === 1 ? `${names[0].split(' ')[0]} is typing` : names.length === 2 ? `${names[0].split(' ')[0]} and ${names[1].split(' ')[0]} are typing` : 'Several people are typing'}</span></>}</div>
