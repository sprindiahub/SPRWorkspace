import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, fmtDay, fmtTime, Notif } from '../api'
import { Icon } from '../icons'

const kind = (n: Notif) => n.is_call ? { i: 'phone', l: 'Call' } : n.task_id ? { i: 'check', l: 'Task' } : n.meeting_id ? { i: 'calendar', l: 'Calendar' } : n.chat_id ? { i: 'chat', l: 'Chat' } : { i: 'bell', l: 'Workspace' }

export default function Notifications() {
  const [list, setList] = useState<Notif[] | null>(null), [f, setF] = useState<'all' | 'unread'>('all'), nav = useNavigate()
  const load = () => api.get<{ notifications: Notif[] }>('/notifications').then(r => setList(r.notifications)).catch(() => setList(l => l || []))
  const changed = () => window.dispatchEvent(new Event('notif-changed'))
  useEffect(() => { load(); const t = setInterval(() => { if (!document.hidden) load() }, 15000); return () => clearInterval(t) }, [])
  const open = async (n: Notif) => {
    if (!n.is_read) { setList(l => l && l.map(x => x.id === n.id ? { ...x, is_read: 1 } as Notif : x)); await api.put(`/notifications/${n.id}/read`).catch(() => {}); changed() }
    if (n.is_call) nav(n.call_chat_id ? '/chat/' + n.call_chat_id : '/calls'); else if (n.task_id) nav(`/workspace/${n.task_id}`); else if (n.meeting_id) nav('/calendar/' + n.meeting_id); else if (n.chat_id) nav('/chat/' + n.chat_id)
  }
  const unread = list?.filter(n => !n.is_read).length || 0, shown = (list || []).filter(n => f === 'all' || !n.is_read)
  let day = ''
  return <div className="page act">
    <div className="page-head"><div><h1>Activity</h1><p className="sub">{unread ? `${unread} unread` : 'You have read everything'}</p></div>
      <button className="btn ghost" disabled={!unread} onClick={async () => { await api.put('/notifications/read-all'); changed(); load() }}><Icon n="check" size={16} /> Mark all as read</button></div>
    <div className="calls-chips">{(['all', 'unread'] as const).map(k => <button key={k} className={'fchip' + (f === k ? ' on' : '')} aria-pressed={f === k} onClick={() => setF(k)}>{k === 'all' ? 'All' : 'Unread'}</button>)}</div>
    {!list ? <div className="empty">Loading…</div> : !shown.length ? <div className="empty act-none"><Icon n="bell" size={30} /><b>{f === 'unread' ? 'Nothing unread' : 'No activity yet'}</b><span>Mentions, task updates and meeting reminders appear here.</span></div> :
      shown.map(n => { const k = kind(n), d = fmtDay(n.created_at), head = d !== day; day = d
        return <div key={n.id}>{head && <h3 className="act-day">{d}</h3>}
          <button className={'act-row' + (n.is_read ? '' : ' unread')} onClick={() => open(n)}><span className={'act-ic k-' + k.i}><Icon n={k.i} size={18} /></span>
            <span className="act-t"><span>{n.message}</span><small>{k.l}</small></span><time>{fmtTime(n.created_at)}</time>{!n.is_read && <i className="act-dot" aria-label="Unread" />}</button></div> })}
  </div>
}
