import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, auth, CallStatus, ChatInfo, ChatItem, fmtDay, fmtSize, fmtTime, isSA, MAX_FILE, Msg, Person, qs, shortAgo, User } from '../api'
import { Icon } from '../icons'
import { Ava, Err, isOnline, Modal, toast } from '../ui'

export const chatsChanged = () => window.dispatchEvent(new Event('chats-changed'))

export function usePeople() {
  const [people, setPeople] = useState<(Person & { is_active?: number; last_seen?: string | null })[]>([])
  useEffect(() => { api.get<{ users: any[] }>('/users').then(r => setPeople(r.users.filter(u => u.is_active !== 0))).catch(() => {}) }, [])
  return people
}

async function fetchFile(mid: number): Promise<Blob> {
  const r = await fetch(`/api/messages/${mid}/file`, { headers: { Authorization: 'Bearer ' + auth.token() } })
  if (!r.ok) throw new Error('File is not available')
  return r.blob()
}
const download = async (m: Msg) => {
  try {
    const b = await fetchFile(m.id), a = document.createElement('a')
    a.href = URL.createObjectURL(b); a.download = m.file!.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000)
  } catch (e: any) { toast(e.message) }
}
function ImageThumb({ m }: { m: Msg }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let u = ''
    fetchFile(m.id).then(b => { u = URL.createObjectURL(b); setSrc(u) }).catch(() => {})
    return () => { if (u) URL.revokeObjectURL(u) }
  }, [m.id])
  return src ? <img className="msg-img" src={src} alt={m.file!.name} onClick={() => window.open(src)} /> : <div className="msg-img ph" />
}
const Body = ({ text, st }: { text: string; st: Record<number, CallStatus> }) => <>{text.split(/(@[A-Za-z0-9._-]{3,40}|\/meet\/\d+)/g).map((p, i) => {
  if (/^\/meet\/\d+$/.test(p)) {
    const s = st[+p.slice(6)]
    if (!s) return <span key={i} className="muted-chip"><Icon n="video" size={14} /> Meeting</span>
    return s.state === 'live' || s.state === 'scheduled'
      ? <Link key={i} className="btn sm joinlink" to={p} onClick={e => e.stopPropagation()}><Icon n="video" size={14} /> {s.state === 'live' ? 'Join meeting' : 'Open meeting'}</Link>
      : <span key={i} className="muted-chip"><Icon n="hangup" size={14} /> {s.state === 'cancelled' ? 'Meeting cancelled' : 'Meeting ended'}</span>
  }
  return p.startsWith('@') && p.length > 3 ? <span key={i} className="mention">{p}</span> : p
})}</>
const fmtDur = (s: number) => s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m` : s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`
const range = (s?: CallStatus) => s?.start_at ? `${fmtDay(s.start_at)}, ${fmtTime(s.start_at)}${s.end_at ? ' – ' + fmtTime(s.end_at) : ''}` : ''
const EMOJI = ['😀', '😂', '😊', '😍', '👍', '🙏', '👏', '🎉', '🔥', '❤️', '😢', '😮', '🤔', '👀', '✅', '💯']

async function playRec(id: number, name: string) {
  try {
    const r = await fetch(`/api/recordings/${id}/file`, { headers: { Authorization: 'Bearer ' + auth.token() } })
    if (!r.ok) throw new Error('Recording is not available')
    const b = await r.blob(), a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000)
  } catch (e: any) { toast(e.message) }
}
function RecapCard({ m, s }: { m: Msg; s?: CallStatus }) {
  const [open, setOpen] = useState(false)
  return <div className="recap">
    <div className="recap-t"><b>{s?.title || 'Meeting'}</b><small>{range(s)}</small>
      <span className="muted-chip"><Icon n="record" size={13} /> Recording{s?.recordings.length ? ` · ${fmtDur(s.recordings.reduce((a, r) => a + r.seconds, 0))}` : ''}</span></div>
    <button className="btn sm" onClick={() => setOpen(!open)}>{open ? 'Hide recap' : 'View recap'}</button>
    {open && <div className="recap-b">
      <p>Call length: <b>{fmtDur(s?.seconds || 0)}</b></p>
      {s?.recordings.length ? s.recordings.map((r, i) => <div key={r.id} className="row" style={{ gap: 8 }}><Icon n="record" size={15} /><span>Recording {i + 1} · {fmtDur(r.seconds)} · {fmtSize(r.size)}</span>
        <button className="btn ghost sm" onClick={() => playRec(r.id, `${s.title}-${i + 1}.webm`)}><Icon n="download" size={14} /> Download</button></div>) : <p className="mute">No recording was saved.</p>}
    </div>}
  </div>
}
function EventRow({ m, st, canJoin }: { m: Msg; st: Record<number, CallStatus>; canJoin: boolean }) {
  const s = m.ref ? st[m.ref] : undefined
  if (m.kind === 'rec_saved') return <div className="evt big"><span className="evt-i"><Icon n="video" size={16} /></span><div className="evt-b"><div className="evt-l">{m.body} <small>{fmtTime(m.created_at)}</small></div><RecapCard m={m} s={s} /></div></div>
  const icon = m.kind === 'call' ? 'video' : m.kind === 'call_end' ? 'hangup' : m.kind === 'rec' ? 'record' : 'users'
  return <div className="evt"><span className="evt-i"><Icon n={icon as any} size={15} /></span>
    <span className="evt-l">{m.body} <small>{fmtTime(m.created_at)}</small></span>
    {m.kind === 'call' && canJoin && s?.state === 'live' && <Link className="btn sm joinlink" to={'/meet/' + m.ref}><Icon n="video" size={14} /> Join</Link>}</div>
}
const REACT: { k: string; icon: string; label: string }[] = [{ k: 'like', icon: 'thumb', label: 'Like' }, { k: 'heart', icon: 'heart', label: 'Love' }, { k: 'done', icon: 'check', label: 'Done' }]

export const kindIcon = (k: string) => k === 'channel' ? 'hash' : k === 'group' ? 'users' : 'user'
export const GroupBadge = ({ icon, size = 40 }: { icon: string; size?: number }) =>
  <span className="ava gbadge" style={{ width: size, height: size }}><Icon n={icon as any} size={Math.round(size * 0.5)} /></span>

function MemberAdmin({ chat, onDone }: { chat: ChatInfo; onDone: () => void }) {
  const people = usePeople(), [add, setAdd] = useState('')
  const inIds = (chat.members || []).map(m => m.id)
  return <div className="info-sec">
    <h4>Manage group</h4>
    <div className="row" style={{ gap: 6 }}>
      <select value={add} onChange={e => setAdd(e.target.value)} style={{ flex: 1 }}><option value="">Add a person…</option>{people.filter(p => !inIds.includes(p.id)).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      <button className="btn sm" disabled={!add} onClick={() => api.post(`/chats/${chat.id}/members`, { user_ids: [+add] }).then(() => { setAdd(''); toast('Person added'); onDone() }).catch(e => toast(e.message))}>Add</button></div>
    <button className="btn danger sm" style={{ marginTop: 8 }} onClick={() => confirm('Delete this group and all its messages? This cannot be undone.') && api.del(`/chats/${chat.id}`).then(() => { toast('Group deleted'); chatsChanged(); location.href = '/chat' }).catch(e => toast(e.message))}>Delete group</button>
  </div>
}

export function ChatView({ id, me, onBack, onDirect }: { id: number; me: User; onBack: () => void; onDirect: (chatId: number) => void }) {
  const [info, setInfo] = useState<ChatInfo | null>(null), [msgs, setMsgs] = useState<Msg[]>([]), [err, setErr] = useState(''), [more, setMore] = useState(false)
  const [text, setText] = useState(''), [reply, setReply] = useState<Msg | null>(null), [editing, setEditing] = useState<Msg | null>(null), [busy, setBusy] = useState(false)
  const [sel, setSel] = useState<number | null>(null), [panel, setPanel] = useState(false), [loaded, setLoaded] = useState(false)
  const [st, setSt] = useState<Record<number, CallStatus>>({}), [muteMenu, setMuteMenu] = useState(false), [tab, setTab] = useState<'chat' | 'shared' | 'recap'>('chat'), [emoji, setEmoji] = useState(false), [menu, setMenu] = useState(false)
  const scroller = useRef<HTMLDivElement>(null), stick = useRef(true), prevH = useRef(0), marked = useRef(0), fileIn = useRef<HTMLInputElement>(null), ta = useRef<HTMLTextAreaElement>(null)

  const merge = (list: Msg[]) => setMsgs(old => { const mp = new Map(old.map(x => [x.id, x])); list.forEach(x => mp.set(x.id, x)); return [...mp.values()].sort((a, b) => a.id - b.id) })
  const loadInfo = useCallback(() => api.get<ChatInfo>(`/chats/${id}`).then(setInfo).catch(e => setErr(e.message)), [id])
  const poll = useCallback(async (first = false) => {
    try {
      const r = await api.get<{ messages: Msg[]; removed: number; can_post: boolean }>(`/chats/${id}/messages?limit=60`)
      merge(r.messages)
      if (first) setMore(r.messages.length >= 60)
      setInfo(i => i ? { ...i, removed: r.removed, can_post: r.can_post } as ChatInfo : i); setLoaded(true)
    } catch (e: any) { if (first) setErr(e.message) }
  }, [id])

  useEffect(() => {
    setInfo(null); setMsgs([]); setErr(''); setLoaded(false); setText(''); setReply(null); setEditing(null); setPanel(false); setTab('chat'); setSt({}); setEmoji(false); setMenu(false); marked.current = 0; stick.current = true
    loadInfo(); poll(true)
    const t = setInterval(() => { if (!document.hidden) poll() }, 3000)
    const t2 = setInterval(() => { if (!document.hidden) loadInfo() }, 20000)
    return () => { clearInterval(t); clearInterval(t2) }
  }, [id, loadInfo, poll])

  useEffect(() => {
    const last = msgs.length ? msgs[msgs.length - 1].id : 0
    if (info?.can_post && last > marked.current && !document.hidden) { marked.current = last; api.post(`/chats/${id}/read`).then(chatsChanged).catch(() => {}) }
  }, [msgs, info?.can_post, id])

  const meetIds = useMemo(() => {
    const ids = new Set<number>()
    msgs.forEach(m => { if (m.ref && (m.kind === 'call' || m.kind === 'call_end' || m.kind === 'rec_saved')) ids.add(m.ref); (m.body?.match(/\/meet\/\d+/g) || []).forEach(x => ids.add(+x.slice(6))) })
    return [...ids].sort((a, b) => a - b).join(',')
  }, [msgs])
  useEffect(() => {
    if (!meetIds) return
    let dead = false
    const go = () => api.get<{ status: Record<number, CallStatus> }>('/meetings/status?ids=' + meetIds).then(r => { if (!dead) setSt(o => ({ ...o, ...r.status })) }).catch(() => {})
    go(); const t = setInterval(() => { if (!document.hidden) go() }, 5000)
    return () => { dead = true; clearInterval(t) }
  }, [meetIds])

  useLayoutEffect(() => {
    const el = scroller.current; if (!el) return
    if (prevH.current) { el.scrollTop += el.scrollHeight - prevH.current; prevH.current = 0 }
    else if (stick.current) el.scrollTop = el.scrollHeight
  }, [msgs])
  const onScroll = () => { const el = scroller.current!; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }
  const older = async () => {
    if (!msgs.length) return
    prevH.current = scroller.current!.scrollHeight
    const r = await api.get<{ messages: Msg[] }>(`/chats/${id}/messages?limit=60&before=${msgs[0].id}`)
    setMore(r.messages.length >= 60); if (!r.messages.length) prevH.current = 0; merge(r.messages)
  }

  const send = async () => {
    const body = text.trim(); if (!body || busy) return
    setBusy(true)
    try {
      if (editing) { await api.put(`/messages/${editing.id}`, { body }); setEditing(null) }
      else { const r = await api.post<{ message: Msg }>(`/chats/${id}/messages`, { body, reply_to: reply?.id }); stick.current = true; merge([r.message]) }
      setText(''); setReply(null); if (ta.current) ta.current.style.height = ''; poll(); chatsChanged()
    } catch (e: any) { toast(e.message) } finally { setBusy(false) }
  }
  const upload = async (f: File) => {
    if (f.size > MAX_FILE) return toast('That file is larger than 25 MB')
    const fd = new FormData(); fd.append('file', f); fd.append('body', text.trim()); setBusy(true)
    try {
      const r = await fetch(`/api/chats/${id}/files`, { method: 'POST', headers: { Authorization: 'Bearer ' + auth.token() }, body: fd })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(typeof d.detail === 'string' ? d.detail : 'Upload failed')
      setText(''); stick.current = true; merge([d.message]); chatsChanged()
    } catch (e: any) { toast(e.message) } finally { setBusy(false); if (fileIn.current) fileIn.current.value = '' }
  }
  const react = (m: Msg, k: string) => api.post(`/messages/${m.id}/react`, { kind: k }).then(() => poll()).catch(e => toast(e.message))
  const remove = (m: Msg) => confirm('Delete this message?') && api.del(`/messages/${m.id}`).then(() => poll()).catch(e => toast(e.message))
  const startEdit = (m: Msg) => { setEditing(m); setReply(null); setText(m.body || ''); setSel(null); ta.current?.focus() }
  const openDirect = async (uid: number) => { try { const r = await api.post<{ id: number }>('/direct', { user_id: uid }); onDirect(r.id) } catch (e: any) { toast(e.message) } }

  const mq = /(^|\s)@([A-Za-z0-9._-]*)$/.exec(text)
  const sugg = mq && info?.members ? info.members.filter(p => p.id !== me.id && p.username && (p.username.toLowerCase().startsWith(mq[2].toLowerCase()) || p.name.toLowerCase().includes(mq[2].toLowerCase()))).slice(0, 5) : []
  const pick = (u: Person) => setText(t => t.replace(/@([A-Za-z0-9._-]*)$/, '@' + u.username + ' '))

  const nav = useNavigate()
  const startMeeting = async (audio = false) => { try { const r = await api.post<{ meeting: { id: number } }>('/meetings/instant', { chat_id: info!.id, audio }); nav('/meet/' + r.meeting.id + '?call=1&join=1&to=' + encodeURIComponent((info!.other as any)?.name || info!.name || '') + (audio ? '&audio=1' : '')) } catch (e: any) { toast(e.message) } }

  if (err && !info) return <div className="empty-pane"><Icon n="lock" size={34} />{err}</div>
  if (!info) return <div className="empty-pane">Loading…</div>
  const o = info.other as any
  const sub = info.kind === 'direct' ? (o?.title || '') + (o && isOnline(o.last_seen) ? ' · Active now' : '') : info.kind === 'channel' ? `${info.team_name}${info.description ? ' · ' + info.description : ''}` : `${info.members?.length ?? 0} members`
  let lastDay = ''

  return <div className="cview">
    <div className="chead">
      <button className="icon-btn back-m" aria-label="Back" onClick={onBack}><Icon n="back" /></button>
      {info.kind === 'direct' && o ? <Ava p={o} size={36} online={isOnline(o.last_seen)} /> : <GroupBadge icon={kindIcon(info.kind)} size={36} />}
      <div className="ctitle"><b>{info.kind === 'channel' && <Icon n="hash" size={15} />}{info.name}</b><small>{sub}</small></div>
      <nav className="ctabs">{(['chat', 'shared', 'recap'] as const).map(t => <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'chat' ? 'Chat' : t === 'shared' ? 'Shared' : 'Recap'}</button>)}</nav>
      {info.can_post && <div className="meetnow">
        <button className="icon-btn callb" aria-label="Call" title="Call" onClick={() => startMeeting(false)}><Icon n="phone" size={19} /></button>
        <button className="icon-btn calld" aria-label="Call options" onClick={() => setMenu(!menu)}><Icon n="chevdown" size={14} /></button>
        {menu && <div className="menu" onMouseLeave={() => setMenu(false)}>
          <button onClick={() => { setMenu(false); startMeeting(false) }}><Icon n="video" size={16} /> Video call</button>
          <button onClick={() => { setMenu(false); startMeeting(true) }}><Icon n="phone" size={16} /> Audio call</button>
          <button onClick={() => { setMenu(false); nav('/calendar') }}><Icon n="calendar" size={16} /> Schedule a meeting</button></div>}
      </div>}
      <div className="meetnow"><button className={'icon-btn' + (info.mute ? ' on' : '')} aria-label="Notifications for this chat" title={info.mute === 1 ? 'Muted' : info.mute === 2 ? 'Mentions only' : 'All alerts on'} onClick={() => setMuteMenu(!muteMenu)}><Icon n="bell" size={19} />{!!info.mute && <small className="mute-tag">{info.mute === 1 ? 'off' : '@'}</small>}</button>
        {muteMenu && <div className="menu" onMouseLeave={() => setMuteMenu(false)}>{([[0, 'All messages'], [2, 'Mentions only'], [1, 'Muted']] as [number, string][]).map(([m, l]) =>
          <button key={m} onClick={() => { setMuteMenu(false); api.put(`/chats/${info.id}/mute`, { mode: m }).then(() => setInfo(i => i ? { ...i, mute: m } as ChatInfo : i)).catch(() => {}) }}>{(info.mute || 0) === m ? '✓ ' : ''}{l}</button>)}</div>}</div>
      <button className={'icon-btn pcount' + (panel ? ' on' : '')} aria-label="Details" title="View and add participants" onClick={() => setPanel(!panel)}><Icon n="userplus" />{info.kind !== 'direct' && <small>{info.members?.length ?? ''}</small>}</button>
    </div>
    <div className="cbody">
      <div className="cmain">
        {tab === 'shared' && <div className="msgs"><div className="mcol">{msgs.filter(m => m.file && !m.deleted).length === 0 ? <div className="empty-pane small">No files have been shared in this chat.</div> :
          msgs.filter(m => m.file && !m.deleted).reverse().map(m => <button key={m.id} className="fcard wide" onClick={() => download(m)}><Icon n="file" size={22} /><span><b>{m.file!.name}</b><small>{m.user_name} · {fmtDay(m.created_at)} · {fmtSize(m.file!.size)}</small></span><Icon n="download" size={18} /></button>)}</div></div>}
        {tab === 'recap' && <div className="msgs"><div className="mcol">{msgs.filter(m => m.kind === 'rec_saved').length === 0 ? <div className="empty-pane small">No meeting recaps yet. Recordings saved from calls in this chat appear here.</div> :
          msgs.filter(m => m.kind === 'rec_saved').reverse().map(m => <RecapCard key={m.id} m={m} s={m.ref ? st[m.ref] : undefined} />)}</div></div>}
        {tab === 'chat' && <div className="msgs" ref={scroller} onScroll={onScroll} onClick={() => { setSel(null); setEmoji(false) }}><div className="mcol">
          {more && <button className="btn ghost sm older" onClick={older}>Load earlier messages</button>}
          {loaded && !msgs.length && <div className="empty-pane small">{info.can_post ? 'No messages yet. Say hello.' : 'No messages were sent before you were removed.'}</div>}
          {msgs.map((m, i) => {
            const mine = m.user_id === me.id, prev = msgs[i - 1]
            const day = fmtDay(m.created_at), newDay = day !== lastDay; lastDay = day
            const cont = !newDay && prev && prev.user_id === m.user_id && new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() < 300000
            return <div key={m.id}>
              {newDay && <div className="daysep"><span>{day}</span></div>}
              {m.kind ? <EventRow m={m} st={st} canJoin={info.can_post} /> :
              <div className={'msg' + (mine ? ' mine' : '') + (cont ? ' cont' : '') + (sel === m.id ? ' sel' : '')} onClick={e => { e.stopPropagation(); setSel(sel === m.id ? null : m.id) }}>
                {!mine && (cont ? <span className="ava-sp" /> : <Ava p={{ id: m.user_id, name: m.user_name, pastel_color: m.user_color }} size={34} />)}
                <div className="bub">
                  {!cont && <div className="mh"><b>{mine ? 'You' : m.user_name}</b><span>{fmtTime(m.created_at)}</span></div>}
                  {m.deleted ? <div className="gone">This message was deleted</div> : <>
                    {m.reply && <div className="quote"><b>{m.reply.user_name}</b><span>{m.reply.text}</span></div>}
                    {m.body && <div className="mtext"><Body text={m.body} st={st} />{!!m.edited && <em className="edited">edited</em>}</div>}
                    {m.file && (/^image\/(png|jpe?g|gif|webp)$/.test(m.file.type)
                      ? <ImageThumb m={m} />
                      : <button className="fcard" onClick={e => { e.stopPropagation(); download(m) }}><Icon n="file" size={22} /><span><b>{m.file.name}</b><small>{fmtSize(m.file.size)}</small></span><Icon n="download" size={18} /></button>)}
                    {Object.keys(m.reactions).length > 0 && <div className="rx">{REACT.filter(r => m.reactions[r.k]?.length).map(r =>
                      <button key={r.k} className={m.reactions[r.k].includes(me.id) ? 'on' : ''} disabled={!info.can_post} onClick={e => { e.stopPropagation(); react(m, r.k) }}><Icon n={r.icon as any} size={13} />{m.reactions[r.k].length}</button>)}</div>}
                  </>}
                  {!m.deleted && info.can_post && <div className="tools" onClick={e => e.stopPropagation()}>
                    {REACT.map(r => <button key={r.k} title={r.label} onClick={() => { react(m, r.k); setSel(null) }}><Icon n={r.icon as any} size={15} /></button>)}
                    <button title="Reply" onClick={() => { setReply(m); setEditing(null); setSel(null); ta.current?.focus() }}><Icon n="reply" size={15} /></button>
                    {mine && m.body && <button title="Edit" onClick={() => startEdit(m)}><Icon n="edit" size={15} /></button>}
                    {(mine || isSA(me)) && <button title="Delete" onClick={() => remove(m)}><Icon n="trash" size={15} /></button>}
                  </div>}
                </div>
              </div>}
            </div>
          })}
        </div></div>}
        {tab === 'chat' && (!info.can_post ? <div className="removed-bar"><Icon n="lock" size={18} /><span><b>You were removed from this chat.</b> You can still read the history up to that point, but you can't send messages or get new updates.</span></div> :
          <div className="composer">
            {(reply || editing) && <div className="ctx"><Icon n={editing ? 'edit' : 'reply'} size={15} /><span>{editing ? 'Editing message' : <>Replying to <b>{reply!.user_name}</b>: {reply!.body || 'attachment'}</>}</span>
              <button className="icon-btn" aria-label="Cancel" onClick={() => { setReply(null); setEditing(null); setText('') }}><Icon n="x" size={16} /></button></div>}
            {sugg.length > 0 && <div className="mention-list">{sugg.map(p => <button key={p.id} onMouseDown={e => { e.preventDefault(); pick(p) }}><Ava p={p} size={26} /><span>{p.name}<small>@{p.username}</small></span></button>)}</div>}
            <div className="cbox">
              <input ref={fileIn} type="file" hidden onChange={e => e.target.files?.[0] && upload(e.target.files[0])} />
              <textarea ref={ta} rows={1} value={text} placeholder={info.kind === 'channel' ? `Message #${info.name}` : 'Type a message'}
                onChange={e => { setText(e.target.value); e.target.style.height = 'auto'; e.target.style.height = Math.min(e.target.scrollHeight, 140) + 'px' }}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !matchMedia('(pointer:coarse)').matches) { e.preventDefault(); send() } }} />
              <div className="ctool">
                <button className="icon-btn" aria-label="Emoji" title="Emoji" onClick={() => setEmoji(!emoji)}><Icon n="smile" size={19} /></button>
                <button className="icon-btn" aria-label="Attach file (25 MB max)" title="Attach file (25 MB max)" disabled={busy || !!editing} onClick={() => fileIn.current?.click()}><Icon n="paperclip" size={19} /></button>
                <button className="icon-btn" aria-label="Start a meeting" title="Meet now" onClick={() => startMeeting()}><Icon n="video" size={19} /></button>
                <span className="grow" />
                <button className="icon-btn sendi" disabled={busy || !text.trim()} aria-label="Send" onClick={send}><Icon n="send" size={20} /></button>
              </div>
              {emoji && <div className="emojis">{EMOJI.map(e => <button key={e} onClick={() => { setText(t => t + e); ta.current?.focus() }}>{e}</button>)}</div>}
            </div>
          </div>)}
      </div>
      {panel && <aside className="info">
        <div className="info-top"><h3>{info.kind === 'direct' ? 'Profile' : 'People'}</h3><button className="icon-btn" aria-label="Close" onClick={() => setPanel(false)}><Icon n="x" size={18} /></button></div>
        {info.kind === 'direct' && o ? <div className="profile"><Ava p={o} size={72} online={isOnline(o.last_seen)} /><b>{o.name}</b><span>{o.title || 'User'}</span>{o.email && <a href={`mailto:${o.email}`}><Icon n="mail" size={15} /> {o.email}</a>}</div> :
          <div className="plist">{info.members?.map(p => <div key={p.id} className="prow">
            <Ava p={p} size={34} /><span><b>{p.name}{p.id === me.id && ' (you)'}</b><small>{p.title || 'User'}</small></span>
            {p.id !== me.id && <button className="icon-btn" title="Message" aria-label={'Message ' + p.name} onClick={() => openDirect(p.id)}><Icon n="chat" size={17} /></button>}
            {isSA(me) && info.kind === 'group' && p.id !== me.id && <button className="icon-btn" title="Remove from group" aria-label={'Remove ' + p.name} onClick={() => confirm(`Remove ${p.name} from this group? They can still read the history up to now.`) && api.del(`/chats/${id}/members/${p.id}`).then(() => { loadInfo(); toast('Removed') }).catch(e => toast(e.message))}><Icon n="x" size={17} /></button>}
          </div>)}</div>}
        {isSA(me) && info.kind === 'group' && <MemberAdmin chat={info} onDone={loadInfo} />}
      </aside>}
    </div>
  </div>
}

function PickPeople({ me, onClose, title, onPick, multi, extra, cta }: { me: User; onClose: () => void; title: string; onPick: (ids: number[]) => void; multi?: boolean; extra?: React.ReactNode; cta?: string }) {
  const people = usePeople().filter(p => p.id !== me.id), [t, setT] = useState(''), [sel, setSel] = useState<number[]>([])
  const list = people.filter(p => (p.name + ' ' + (p.title || '') + ' ' + (p.username || '')).toLowerCase().includes(t.toLowerCase()))
  return <Modal title={title} onClose={onClose}>
    {extra}
    <input type="search" placeholder="Search by name or role" value={t} onChange={e => setT(e.target.value)} autoFocus />
    <div className="pick-list">{list.map(p => <button key={p.id} className={'prow pick' + (sel.includes(p.id) ? ' on' : '')} onClick={() => multi ? setSel(s => s.includes(p.id) ? s.filter(x => x !== p.id) : [...s, p.id]) : onPick([p.id])}>
      <Ava p={p} size={34} online={isOnline(p.last_seen)} /><span><b>{p.name}</b><small>{p.title || 'User'}</small></span>{multi && sel.includes(p.id) && <Icon n="check" size={18} />}</button>)}
      {!list.length && <div className="empty">No one found.</div>}</div>
    {multi && <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={!sel.length} onClick={() => onPick(sel)}>{cta || 'Create'} ({sel.length})</button></div>}
  </Modal>
}

export default function ChatsPage({ me }: { me: User }) {
  const { id } = useParams(), nav = useNavigate()
  const [chats, setChats] = useState<ChatItem[]>([]), [term, setTerm] = useState(''), [hits, setHits] = useState<any[]>([]), [modal, setModal] = useState<'' | 'dm' | 'group'>(''), [gname, setGname] = useState(''), [err, setErr] = useState('')
  const load = useCallback(() => api.get<{ chats: ChatItem[] }>('/chats').then(r => setChats(r.chats)).catch(() => {}), [])
  useEffect(() => { load(); const t = setInterval(() => { if (!document.hidden) load() }, 5000); window.addEventListener('chats-changed', load); return () => { clearInterval(t); window.removeEventListener('chats-changed', load) } }, [load])
  useEffect(() => { document.body.classList.toggle('in-thread', !!id); return () => document.body.classList.remove('in-thread') }, [id])
  useEffect(() => {
    if (term.trim().length < 2) { setHits([]); return }
    const t = setTimeout(() => api.get<{ messages: any[] }>('/search?' + qs({ term })).then(r => setHits(r.messages)).catch(() => {}), 300)
    return () => clearTimeout(t)
  }, [term])
  const [pill, setPill] = useState<'all' | 'unread' | 'chats' | 'channels'>('all'), [shut, setShut] = useState<Record<string, boolean>>({})
  const base = chats.filter(c => c.name.toLowerCase().includes(term.toLowerCase()) && (pill !== 'unread' || c.unread > 0))
  const dms = pill === 'channels' ? [] : base.filter(c => c.kind !== 'channel'), chans = pill === 'chats' ? [] : base.filter(c => c.kind === 'channel')
  const list = [...dms, ...chans], unreadAll = chats.reduce((a, c) => a + (c.unread || 0), 0)
  const row = (c: ChatItem) => c.kind === 'channel'
    ? <button key={c.id} className={'lrow' + (c.unread ? ' unread' : '')} onClick={() => nav(`/teams?chat=${c.id}`)}>
        <GroupBadge icon="hash" size={36} /><span className="lt"><b>{c.name}<small>{c.last ? shortAgo(c.last.at) : ''}</small></b><span className="snip">{c.last ? c.last.by.split(' ')[0] + ': ' + c.last.text : c.description || 'Channel'}</span></span>
        {c.unread > 0 && <em className="ubadge">{c.unread > 99 ? '99+' : c.unread}</em>}</button>
    : <button key={c.id} className={'lrow' + (String(c.id) === id ? ' sel' : '') + (c.unread ? ' unread' : '')} onClick={() => nav('/chat/' + c.id)}>
        {c.other ? <Ava p={c.other as any} size={36} online={isOnline((c.other as any).last_seen)} /> : <GroupBadge icon="users" size={36} />}
        <span className="lt"><b>{c.name}{c.removed ? <Icon n="lock" size={13} /> : null}<small>{c.last ? shortAgo(c.last.at) : ''}</small></b>
          <span className="snip">{c.removed ? 'You were removed from this chat' : c.last ? (c.last.mine ? 'You: ' : c.kind === 'group' ? c.last.by.split(' ')[0] + ': ' : '') + c.last.text : (c.other as any)?.title || 'No messages yet'}</span></span>
        {c.unread > 0 && <em className="ubadge">{c.unread > 99 ? '99+' : c.unread}</em>}</button>
  const sec = (k: string, label: string, items: ChatItem[]) => items.length > 0 && <div key={k}>
    <button className="lsec-h" onClick={() => setShut(o => ({ ...o, [k]: !o[k] }))}><Icon n={shut[k] ? 'chevron' : 'chevdown'} size={14} /> {label} <small>{items.length}</small></button>
    {!shut[k] && items.map(row)}</div>
  const startDm = async (ids: number[]) => { try { const r = await api.post<{ id: number }>('/direct', { user_id: ids[0] }); setModal(''); load(); nav('/chat/' + r.id) } catch (e: any) { toast(e.message) } }
  const mkGroup = async (ids: number[]) => { setErr(''); try { const r = await api.post<{ id: number }>('/groups', { name: gname, member_ids: ids }); setModal(''); setGname(''); load(); nav('/chat/' + r.id); toast('Group created') } catch (e: any) { setErr(e.message) } }

  return <div className={'split' + (id ? ' has-cur' : '')}>
    <section className="lpane">
      <div className="lhead"><h2>Chat</h2><div className="row" style={{ gap: 2 }}>
        {isSA(me) && <button className="icon-btn" title="New group chat" aria-label="New group chat" onClick={() => { setErr(''); setModal('group') }}><Icon n="users" /></button>}
        <button className="icon-btn" title="New chat" aria-label="New chat" onClick={() => setModal('dm')}><Icon n="edit" /></button></div></div>
      <div className="lsearch"><Icon n="search" size={16} /><input type="search" placeholder="Search chats and messages" value={term} onChange={e => setTerm(e.target.value)} /></div>
      <div className="pills">{([['all', 'All'], ['unread', `Unread${unreadAll ? ' (' + unreadAll + ')' : ''}`], ['chats', 'Chats'], ['channels', 'Channels']] as const).map(([k, l]) => <button key={k} className={pill === k ? 'on' : ''} onClick={() => setPill(k)}>{l}</button>)}</div>
      <div className="llist">
        {term.trim().length >= 2 && hits.length > 0 && <><div className="lsec">Messages</div>{hits.map(h => <button key={'h' + h.id} className="lrow" onClick={() => { setTerm(''); nav(h.chat_kind === 'channel' ? `/teams?chat=${h.chat_id}` : `/chat/${h.chat_id}`) }}>
          <GroupBadge icon="search" /><span className="lt"><b>{h.chat_name} <small>{shortAgo(h.created_at)}</small></b><span className="snip">{h.user_name}: {h.body || h.file?.name}</span></span></button>)}<div className="lsec">Chats</div></>}
        {sec('chats', 'Chats', dms)}
        {sec('chans', 'Teams and channels', chans)}
        {!list.length && term.trim().length < 2 && <div className="empty">No chats yet.<br />Use the pencil to start a conversation.</div>}
      </div>
    </section>
    <section className="cpane">{id ? <ChatView key={id} id={+id} me={me} onBack={() => nav('/chat')} onDirect={cid => nav('/chat/' + cid)} /> : <div className="empty-pane"><Icon n="chat" size={40} /><b>Your conversations</b>Pick a chat on the left or start a new one.</div>}</section>
    {modal === 'dm' && <PickPeople me={me} title="New chat" onClose={() => setModal('')} onPick={startDm} />}
    {modal === 'group' && <PickPeople me={me} title="New group chat" multi cta="Create group" onClose={() => setModal('')} onPick={mkGroup}
      extra={<><Err e={err} /><label>Group name<input value={gname} onChange={e => setGname(e.target.value)} /></label></>} />}
  </div>
}
