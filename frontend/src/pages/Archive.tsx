import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, fmtDate, qs, Task, User, PRIORITIES } from '../api'
import { Avatars, Prio, Status, toast } from '../ui'

export default function Archive({ user }: { user: User }) {
  const nav = useNavigate(), [tasks, setTasks] = useState<Task[]>([]), [search, setSearch] = useState(''), [priority, setPriority] = useState(''), [time, setTime] = useState('')
  const [status, setStatus] = useState('Archived_All'), [sort, setSort] = useState(''), [err, setErr] = useState('')
  const load = () => api.get<{ tasks: Task[] }>('/tasks?' + qs({ status, search, priority, time, sort })).then(r => setTasks(r.tasks))
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t) }, [status, search, priority, time, sort])
  const act = async (fn: () => Promise<unknown>, m: string) => { try { await fn(); toast(m); load() } catch (e: any) { setErr(e.message) } }
  return <div className="page">
    <div className="page-head"><div><h1>Archive</h1><p className="sub">Closed and archived tasks — nothing is ever lost</p></div></div>
    {err && <div className="notice err">{err}</div>}
    <div className="card row filtcard">
      <input type="search" placeholder="Search…" value={search} onChange={e => setSearch(e.target.value)} style={{ maxWidth: 260 }} />
      <select value={status} onChange={e => setStatus(e.target.value)}><option value="Archived_All">Closed + Archived</option><option value="Closed">Closed</option><option value="Archived">Archived</option></select>
      <select value={priority} onChange={e => setPriority(e.target.value)}><option value="">Any priority</option>{PRIORITIES.map(p => <option key={p}>{p}</option>)}</select>
      <select value={time} onChange={e => setTime(e.target.value)}><option value="">Any time</option><option value="7d">Last 7 days</option><option value="30d">Last 30 days</option><option value="3m">Last 3 months</option></select>
      <select value={sort} onChange={e => setSort(e.target.value)}><option value="">Recently updated</option><option value="oldest">Oldest</option><option value="title_asc">Title A–Z</option><option value="priority">Priority</option></select>
    </div>
    <div className="card flush"><div className="scroll"><table className="stack">
      <thead><tr><th>Task</th><th>Priority</th><th>Status</th><th>Owner</th><th>People</th><th>Updated</th><th></th></tr></thead>
      <tbody>{tasks.length === 0 ? <tr><td colSpan={7} className="empty">Nothing here.</td></tr> : tasks.map(t => <tr key={t.id} className="click" onClick={() => nav(`/workspace/${t.id}`)}>
        <td className="ttl"><b>{t.title}</b></td><td data-l="Priority"><Prio v={t.priority} /></td><td data-l="Status"><Status v={t.status} /></td><td data-l="Owner">{t.creator_name}</td><td data-l="People"><Avatars list={t.participants} /></td><td className="nowrap" data-l="Updated">{fmtDate(t.updated_at)}</td>
        <td className="nowrap" onClick={e => e.stopPropagation()}>
          {t.status !== 'Open' && <button className="btn ghost sm" onClick={() => act(() => api.put(`/tasks/${t.id}/reopen`), 'Reopened')}>Reopen</button>}{' '}
          {user.role === 'superadmin' && t.status === 'Closed' && <button className="btn ghost sm" onClick={() => act(() => api.put(`/tasks/${t.id}/archive`), 'Archived')}>Archive</button>}</td></tr>)}</tbody>
    </table></div></div></div>
}
