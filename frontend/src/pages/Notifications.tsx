import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, fmtDT, Notif } from '../api'

export default function Notifications() {
  const [list, setList] = useState<Notif[] | null>(null), nav = useNavigate()
  const load = () => api.get<{ notifications: Notif[] }>('/notifications').then(r => setList(r.notifications))
  const changed = () => window.dispatchEvent(new Event('notif-changed'))
  useEffect(() => { load() }, [])
  const open = async (n: Notif) => { if (!n.is_read) { await api.put(`/notifications/${n.id}/read`); changed() } if (n.task_id) nav(`/workspace/${n.task_id}`); else if (n.meeting_id) nav('/calendar/' + n.meeting_id); else if (n.chat_id) nav('/chat/' + n.chat_id); else load() }
  const unread = list?.filter(n => !n.is_read).length || 0
  return <div className="page">
    <div className="page-head"><div><h1>Activity</h1><p className="sub">{unread} unread</p></div>
      <button className="btn ghost" disabled={!unread} onClick={async () => { await api.put('/notifications/read-all'); changed(); load() }}>Mark all read</button></div>
    <div className="card flush">{!list ? <div className="empty">Loading…</div> : list.length === 0 ? <div className="empty">You're all caught up</div> :
      list.map(n => <div key={n.id} className={'nitem' + (n.is_read ? '' : ' unread')} onClick={() => open(n)}>
        {n.is_read ? <span style={{ width: 9 }} /> : <span className="dot" />}<div style={{ flex: 1 }}>{n.message}</div><small className="mute nowrap">{fmtDT(n.created_at)}</small></div>)}</div></div>
}
