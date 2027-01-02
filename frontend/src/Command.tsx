import { ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, chatPath, ChatItem, isSA, Msg, PersonHit, plain, shortAgo, User } from './api'
import { Icon, IconName } from './icons'
import { Ava, Modal, toast, useEscape } from './ui'

type Row = { key: string; group: string; icon: ReactNode; title: ReactNode; sub?: ReactNode; side?: ReactNode; go: () => void }

/** Marks the searched words inside a result. */
export const Hit = ({ text, term }: { text: string; term: string }) => {
  const t = term.trim(); if (t.length < 2) return <>{text}</>
  const i = text.toLowerCase().indexOf(t.toLowerCase()); if (i < 0) return <>{text}</>
  const from = Math.max(0, i - 40)
  return <>{from > 0 && '…'}{text.slice(from, i)}<mark>{text.slice(i, i + t.length)}</mark>{text.slice(i + t.length)}</>
}

export const startCall = (nav: (p: string) => void, u: { id: number; name: string }, audio: boolean) =>
  api.post<{ id: number }>('/direct', { user_id: u.id })
    .then(c => api.post<{ meeting: { id: number } }>('/meetings/instant', { chat_id: c.id, audio }))
    .then(r => nav(`/meet/${r.meeting.id}?call=1&join=1&to=${encodeURIComponent(u.name)}${audio ? '&audio=1' : ''}`)).catch((e: any) => toast(e.message))

export default function Command({ me, onClose, onKeys, onPrefs, onFlip }: { me: User; onClose: () => void; onKeys: () => void; onPrefs: () => void; onFlip: () => void }) {
  const nav = useNavigate(), [term, setTerm] = useState(''), [at, setAt] = useState(0), [busy, setBusy] = useState(false)
  const [people, setPeople] = useState<PersonHit[]>([]), [chats, setChats] = useState<ChatItem[]>([]), [msgs, setMsgs] = useState<Msg[]>([])
  const list = useRef<HTMLDivElement>(null), turn = useRef(0)
  useEscape(onClose)
  useEffect(() => { api.get<{ chats: ChatItem[] }>('/chats').then(r => setChats(r.chats)).catch(() => {}) }, [])
  useEffect(() => {
    const t = term.trim(), n = ++turn.current; setAt(0)
    if (!t) { setPeople([]); setMsgs([]); setBusy(false); return }
    setBusy(true)
    const h = setTimeout(async () => {
      const [p, m] = await Promise.all([
        api.get<{ people: PersonHit[] }>('/people?limit=6&q=' + encodeURIComponent(t)).catch(() => ({ people: [] })),
        t.length > 1 ? api.get<{ messages: Msg[] }>('/search?term=' + encodeURIComponent(t)).catch(() => ({ messages: [] })) : { messages: [] as Msg[] }])
      if (n !== turn.current) return
      setPeople(p.people.filter(x => x.id !== me.id)); setMsgs(m.messages.slice(0, 8)); setBusy(false)
    }, 160)
    return () => clearTimeout(h)
  }, [term])
  const go = (p: string) => { onClose(); nav(p) }
  const rows = useMemo<Row[]>(() => {
    const t = term.trim().toLowerCase(), has = (s: string) => !t || s.toLowerCase().includes(t)
    const act = (key: string, icon: IconName, title: string, words: string, fn: () => void, sub?: string): Row & { words: string } => ({ key, group: 'Go to', icon: <i className="cmd-ic"><Icon n={icon} size={18} /></i>, title, sub, go: fn, words })
    const acts = [
      act('new', 'edit', 'New chat', 'new chat message start', () => go('/chat?new=1')),
      act('meet', 'calendar', 'Calendar and meetings', 'calendar meeting schedule event', () => go('/calendar')),
      act('task', 'plus', 'New task', 'new task create', () => go('/workspace?new=1')),
      act('act', 'activity', 'Activity', 'activity notifications alerts', () => go('/notifications')),
      act('calls', 'phone', 'Calls', 'calls history phone', () => go('/calls')),
      act('teams', 'users', 'Teams and channels', 'teams channels', () => go('/teams')),
      act('tasks', 'check', 'Tasks', 'tasks dashboard board', () => go('/tasks')),
      ...(isSA(me) ? [act('admin', 'settings', 'Admin console', 'admin users departments audit', () => go('/admin'))] : []),
      act('prefs', 'bell', 'Status and sounds', 'status ringtone sound message settings', () => { onClose(); onPrefs() }),
      act('theme', 'moon', 'Switch light or dark mode', 'theme dark light mode', () => { onFlip(); onClose() }),
      act('keys', 'keyboard', 'Keyboard shortcuts', 'keyboard shortcuts keys help', () => { onClose(); onKeys() }),
    ].filter(a => has(a.title + ' ' + a.words))
    const cs = chats.filter(c => has(c.name) && (c.kind !== 'direct' || !t)).slice(0, t ? 5 : 6)
    const person = (p: PersonHit): Row => ({
      key: 'p' + p.id, group: 'People', icon: <Ava p={p} size={34} online={!!p.online} status={p.status} />, title: <Hit text={p.name} term={term} />, sub: [p.title, p.department].filter(Boolean).join(', ') || p.username,
      go: () => api.post<{ id: number }>('/direct', { user_id: p.id }).then(c => go('/chat/' + c.id)).catch((e: any) => toast(e.message)),
      side: <><button className="icon-btn" title={'Voice call ' + p.name} aria-label={'Voice call ' + p.name} onClick={e => { e.stopPropagation(); onClose(); startCall(nav, p, true) }}><Icon n="phone" size={17} /></button><button className="icon-btn" title={'Video call ' + p.name} aria-label={'Video call ' + p.name} onClick={e => { e.stopPropagation(); onClose(); startCall(nav, p, false) }}><Icon n="video" size={17} /></button></>,
    })
    const chat = (c: ChatItem): Row => ({
      key: 'c' + c.id, group: t ? 'Chats and channels' : 'Recent', icon: c.other ? <Ava p={c.other} size={34} /> : <i className="cmd-ic"><Icon n={c.kind === 'channel' ? 'hash' : 'users'} size={18} /></i>,
      title: <Hit text={c.name} term={term} />, sub: c.last ? c.last.text : c.description || undefined, go: () => go(chatPath(c)),
    })
    const msg = (m: Msg): Row => ({
      key: 'm' + m.id, group: 'Messages', icon: <Ava p={{ id: m.user_id, name: m.user_name, pastel_color: m.user_color }} size={34} />,
      title: <Hit text={plain(m.body) || m.file?.name || ''} term={term} />, sub: `${m.user_name} in ${m.chat_name || 'chat'}, ${shortAgo(m.created_at)}`, go: () => go(chatPath({ id: m.chat_id, kind: m.chat_kind }, m.id)),
    })
    return [...people.map(person), ...cs.map(chat), ...msgs.map(msg), ...acts.slice(0, t ? 6 : 12)]
  }, [term, people, chats, msgs])
  const cur = Math.min(at, rows.length - 1)
  useEffect(() => { list.current?.querySelector('.cmd-row.on')?.scrollIntoView({ block: 'nearest' }) }, [cur])
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setAt((cur + 1) % Math.max(1, rows.length)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((cur - 1 + rows.length) % Math.max(1, rows.length)) }
    else if (e.key === 'Enter' && rows[cur]) { e.preventDefault(); rows[cur].go() }
  }
  return <div className="cmd-bg" onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <div className="cmd" role="dialog" aria-label="Search">
      <div className="cmd-in"><Icon n="search" size={19} /><input autoFocus value={term} onChange={e => setTerm(e.target.value)} onKeyDown={key} placeholder="Search people, chats, messages and files" aria-label="Search" />{busy && <i className="spin" />}<button className="icon-btn" aria-label="Close search" onClick={onClose}><Icon n="x" size={17} /></button></div>
      <div className="cmd-list" ref={list}>
        {rows.map((r, i) => <div key={r.key}>
          {(i === 0 || rows[i - 1].group !== r.group) && <div className="cmd-g">{r.group}</div>}
          <div className={'cmd-row' + (i === cur ? ' on' : '')} onMouseMove={() => at !== i && setAt(i)} onClick={r.go} role="option" aria-selected={i === cur}>
            {r.icon}<span className="cmd-t"><b>{r.title}</b>{r.sub && <small>{r.sub}</small>}</span>{r.side && <span className="cmd-side">{r.side}</span>}</div>
        </div>)}
        {!rows.length && !busy && <p className="cmd-none">Nothing matches “{term.trim()}”. Try a name, a department or a word from a message.</p>}
      </div>
      <div className="cmd-foot"><span><kbd>↑</kbd><kbd>↓</kbd> to move</span><span><kbd>Enter</kbd> to open</span><span><kbd>Esc</kbd> to close</span></div>
    </div></div>
}

const KEYS: [string, [string, string][]][] = [
  ['Anywhere', [['Ctrl K', 'Search people, chats and messages'], ['Alt 1 to 6', 'Activity, Chat, Calendar, Calls, Teams, Tasks'], ['Alt N', 'Start a new chat'], ['Ctrl /', 'Show this list'], ['Esc', 'Close the open window']]],
  ['In a chat', [['Enter', 'Send the message'], ['Shift Enter', 'Start a new line'], ['Ctrl B', 'Bold'], ['Ctrl I', 'Italic'], ['↑', 'Edit your last message, when the box is empty'], ['@', 'Mention someone']]],
  ['In a call', [['M', 'Mute or unmute'], ['V', 'Camera on or off']]],
]
export const Shortcuts = ({ onClose }: { onClose: () => void }) => <Modal title="Keyboard shortcuts" onClose={onClose}>
  {KEYS.map(([h, l]) => <div key={h} className="keys"><h4>{h}</h4>{l.map(([k, t]) => <div key={k}><span>{t}</span><span>{k.split(' ').map((x, i) => x === 'to' ? <i key={i}>to</i> : <kbd key={i}>{x}</kbd>)}</span></div>)}</div>)}
</Modal>
