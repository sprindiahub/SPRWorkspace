import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, fmtDate } from '../api'
import { Prio, Status } from '../ui'
import { Icon } from '../icons'

type S = { open: number; closed: number; archived: number; overdue: number; due_today: number; assigned_to_me: number; created_by_me: number; by_priority: Record<string, number>; recent: any[] }
const COL: Record<string, string> = { Low: '#78909c', Medium: '#1f4e9c', High: '#d98200', Urgent: '#c62828' }

export default function Dashboard() {
  const [s, setS] = useState<S | null>(null)
  useEffect(() => { api.get<S>('/tasks/stats').then(setS) }, [])
  if (!s) return <div className="center">Loading…</div>
  const max = Math.max(1, ...Object.values(s.by_priority))
  const kpi = (l: string, v: number, to: string, c?: string) => <Link to={to} className="kpi" style={c ? { borderLeftColor: c } : undefined}><span className="l">{l}</span><span className="v" style={c ? { color: c } : undefined}>{v}</span></Link>
  return <div className="page">
    <div className="page-head"><div><h1>Dashboard</h1><p className="sub">Where your team's work stands today</p></div><Link className="btn" to="/workspace?new=1"><Icon n="plus" size={16} /> New task</Link></div>
    <div className="kpis">
      {kpi('Open tasks', s.open, '/workspace')}{kpi('Assigned to me', s.assigned_to_me, '/workspace?status=Assigned')}
      {kpi('Created by me', s.created_by_me, '/workspace?status=Created')}{kpi('Overdue', s.overdue, '/workspace?sort=due_soon', 'var(--err)')}
      {kpi('Due today', s.due_today, '/workspace?sort=due_soon', 'var(--warn)')}{kpi('Closed', s.closed, '/archive', 'var(--ok)')}
    </div>
    <div className="grid2">
      <div className="card"><h2>Open tasks by priority</h2><div className="hbars">
        {Object.entries(s.by_priority).map(([k, v]) => <div className="hb" key={k}><span className="hb-l">{k}</span><span className="hb-t"><span className="hb-f" style={{ display: 'block', width: `${(v / max) * 100}%`, background: COL[k] }} /></span><span className="hb-v">{v}</span></div>)}
      </div></div>
      <div className="card flush"><div style={{ padding: '16px 20px 6px' }}><h2>Recent activity</h2></div>
        {s.recent.length === 0 ? <div className="empty">No tasks yet</div> : s.recent.map(t =>
          <Link key={t.id} to={`/workspace/${t.id}`} className="nitem" style={{ color: 'inherit' }}>
            <div style={{ flex: 1, minWidth: 0 }}><b style={{ fontSize: 13 }}>{t.title}</b><br /><small className="mute">Due {fmtDate(t.due_date)}</small></div><Prio v={t.priority} /><Status v={t.status} /></Link>)}
      </div>
    </div></div>
}
