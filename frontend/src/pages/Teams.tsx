import { useCallback, useEffect, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { api, Dept, isSA, Team, TeamDetail, User } from '../api'
import { Icon } from '../icons'
import { Ava, Err, isOnline, Modal, toast } from '../ui'
import { ChatView, chatsChanged, GroupBadge, usePeople } from './Chat'

function PeoplePick({ label, people, value, onChange }: { label: string; people: { id: number; name: string; title?: string | null }[]; value: number[]; onChange: (v: number[]) => void }) {
  return <div><label>{label}</label><div className="pcheck">{people.map(p => <label key={p.id} className={value.includes(p.id) ? 'on' : ''}>
    <input type="checkbox" checked={value.includes(p.id)} onChange={() => onChange(value.includes(p.id) ? value.filter(x => x !== p.id) : [...value, p.id])} />{p.name}</label>)}</div></div>
}

function NewTeam({ me, onClose, onDone }: { me: User; onClose: () => void; onDone: (id: number) => void }) {
  const sa = isSA(me), people = usePeople().filter(p => sa || p.id !== me.id), [depts, setDepts] = useState<Dept[]>([])
  const [f, setF] = useState({ name: '', description: '', department_id: '' }), [owners, setOwners] = useState<number[]>([]), [members, setMembers] = useState<number[]>([]), [err, setErr] = useState('')
  useEffect(() => { api.get<{ departments: Dept[] }>('/departments').then(r => setDepts(r.departments)).catch(() => {}) }, [])
  const save = async () => {
    try {
      const r = await api.post<{ id: number }>('/teams', { name: f.name, description: f.description, department_id: f.department_id ? +f.department_id : null, owner_ids: owners, member_ids: members.filter(m => !owners.includes(m)) })
      toast('Team created'); chatsChanged(); onDone(r.id)
    } catch (e: any) { setErr(e.message) }
  }
  return <Modal title="Create a team" onClose={onClose}>
    <Err e={err} />
    <label>Team name<input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></label>
    <label>Description<input value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></label>
    <label>Department<select value={f.department_id} onChange={e => setF({ ...f, department_id: e.target.value })}><option value="">No department</option>{depts.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
    {!sa && <p className="mute">You will own this team: you can add people, add channels, and rename or delete it.</p>}
    <PeoplePick label={sa ? 'Owners (manage the team)' : 'More owners (optional)'} people={people} value={owners} onChange={setOwners} />
    <PeoplePick label="Members" people={people.filter(p => !owners.includes(p.id))} value={members} onChange={setMembers} />
    <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={!f.name.trim() || (sa && !owners.length)} onClick={save}>Create team</button></div>
  </Modal>
}

function TeamPanel({ teamId, me, onChanged, onOpen, onGone }: { teamId: number; me: User; onChanged: () => void; onOpen: (chatId: number) => void; onGone: () => void }) {
  const [t, setT] = useState<TeamDetail | null>(null), [chans, setChans] = useState<Team['channels']>([]), [add, setAdd] = useState(''), [err, setErr] = useState(''), [chName, setChName] = useState('')
  const people = usePeople()
  const load = useCallback(() => {
    api.get<TeamDetail>(`/teams/${teamId}`).then(setT).catch(e => setErr(e.message))
    api.get<{ teams: Team[] }>('/teams').then(r => setChans(r.teams.find(x => x.id === teamId)?.channels || [])).catch(() => {})
  }, [teamId])
  useEffect(() => { setT(null); setErr(''); load() }, [load])
  const run = (p: Promise<any>, ok: string) => p.then(() => { toast(ok); load(); onChanged() }).catch(e => toast(e.message))
  if (err) return <div className="empty-pane"><Icon n="lock" size={34} />{err}</div>
  if (!t) return <div className="empty-pane">Loading…</div>
  const ids = t.members.map(m => m.id), manage = t.can_manage, mine = t.members.some(m => m.id === me.id)
  return <div className="tpanel">
    <div className="thead"><GroupBadge icon="building" size={54} /><div><h2 style={{ margin: 0 }}>{t.name}</h2><p className="mute">{t.description || 'No description'}</p></div>
      <div className="row" style={{ marginLeft: 'auto', gap: 8 }}>
      {manage && <button className="btn ghost sm" onClick={() => { const n = prompt('Team name', t.name); if (n?.trim() && n.trim() !== t.name) run(api.put(`/teams/${teamId}`, { name: n, description: t.description, department_id: t.department_id }), 'Team renamed') }}><Icon n="edit" size={15} /> Rename</button>}
      {mine && <button className="btn ghost sm" onClick={() => confirm(`Leave ${t.name}? You keep read-only access to past messages.`) && api.del(`/teams/${teamId}/members/${me.id}`).then(() => { toast('You left the team'); onChanged(); onGone() }).catch(e => toast(e.message))}>Leave</button>}
      {manage && <button className="btn danger sm" onClick={() => confirm(`Delete the team "${t.name}" with all its channels and messages? This cannot be undone.`) && run(api.del(`/teams/${teamId}`), 'Team deleted').then(onGone)}><Icon n="trash" size={15} /> Delete</button>}</div></div>
    <div className="card">
      <h2>Channels</h2>
      {chans.map(c => <button key={c.id} className="prow pick" onClick={() => onOpen(c.id)}><GroupBadge icon="hash" size={32} /><span><b>{c.name}</b><small>{c.description || 'Channel'}</small></span>{c.unread > 0 && <em className="ubadge">{c.unread}</em>}
        {manage && <span className="row" style={{ gap: 0, marginLeft: 'auto' }} onClick={e => e.stopPropagation()}>
          <span className="icon-btn" role="button" title="Rename channel" onClick={() => { const n = prompt('Channel name', c.name); if (n?.trim()) run(api.put(`/chats/${c.id}/rename`, { name: n }), 'Renamed') }}><Icon n="edit" size={16} /></span>
          <span className="icon-btn" role="button" title="Delete channel" onClick={() => confirm(`Delete channel "${c.name}"?`) && run(api.del(`/chats/${c.id}`), 'Channel deleted')}><Icon n="trash" size={16} /></span></span>}</button>)}
      {manage && <div className="row" style={{ marginTop: 10 }}><input placeholder="New channel name" value={chName} onChange={e => setChName(e.target.value)} style={{ flex: 1 }} /><button className="btn sm" disabled={!chName.trim()} onClick={() => run(api.post(`/teams/${teamId}/channels`, { name: chName }), 'Channel created').then(() => setChName(''))}><Icon n="plus" size={15} /> Add channel</button></div>}
    </div>
    <div className="card">
      <h2>Members ({t.members.length})</h2>
      {t.members.map(m => <div key={m.id} className="prow"><Ava p={m as any} size={36} online={isOnline((m as any).last_seen)} status={(m as any).status} /><span><b>{m.name}{m.id === me.id && ' (you)'}</b><small>{m.title || 'User'}{m.email ? ', ' + m.email : ''}</small></span>
        <span className={'badge ' + (m.role === 'owner' ? 'warn' : 'mute')} style={{ marginLeft: 'auto' }}>{m.role === 'owner' ? 'Owner' : 'Member'}</span>
        {manage && <button className="icon-btn" title={m.role === 'owner' ? 'Make member' : 'Make owner'} aria-label="Change role" onClick={() => run(api.put(`/teams/${teamId}/members/${m.id}`, { role: m.role === 'owner' ? 'member' : 'owner' }), 'Role updated')}><Icon n="shield" size={17} /></button>}
        {manage && m.id !== me.id && <button className="icon-btn" title="Remove from team" aria-label={'Remove ' + m.name} onClick={() => confirm(`Remove ${m.name} from ${t.name}? They keep read-only access to past messages.`) && run(api.del(`/teams/${teamId}/members/${m.id}`), 'Member removed')}><Icon n="x" size={17} /></button>}</div>)}
      {t.can_manage && <div className="row" style={{ marginTop: 10 }}>
        <select value={add} onChange={e => setAdd(e.target.value)} style={{ flex: 1 }}><option value="">Add a person…</option>{people.filter(p => !ids.includes(p.id)).map(p => <option key={p.id} value={p.id}>{p.name}{p.title ? ', ' + p.title : ''}</option>)}</select>
        <button className="btn sm" disabled={!add} onClick={() => run(api.post(`/teams/${teamId}/members`, { user_ids: [+add], role: 'member' }), 'Member added').then(() => setAdd(''))}><Icon n="plus" size={15} /> Add</button></div>}
    </div>
  </div>
}

export default function TeamsPage({ me }: { me: User }) {
  const { id } = useParams(), nav = useNavigate()
  const [teams, setTeams] = useState<Team[]>([]), [depts, setDepts] = useState<Dept[]>([]), [open, setOpen] = useState<number[]>([]), [teamSel, setTeamSel] = useState<number | null>(null), [creating, setCreating] = useState(false), [term, setTerm] = useState('')
  const load = useCallback(() => api.get<{ teams: Team[] }>('/teams').then(r => setTeams(r.teams)).catch(() => {}), [])
  useEffect(() => { load(); api.get<{ departments: Dept[] }>('/departments').then(r => setDepts(r.departments)).catch(() => {}); const t = setInterval(() => { if (!document.hidden) load() }, 6000); window.addEventListener('chats-changed', load); return () => { clearInterval(t); window.removeEventListener('chats-changed', load) } }, [load])
  useEffect(() => { document.body.classList.toggle('in-thread', !!id || teamSel !== null); return () => document.body.classList.remove('in-thread') }, [id, teamSel])
  const loc = useLocation()
  useEffect(() => { const q = new URLSearchParams(loc.search), c = q.get('chat'); if (c) { setTeamSel(null); nav('/teams/' + c + (q.get('m') ? '?m=' + q.get('m') : ''), { replace: true }) } }, [loc.search])
  const holder = id ? teams.find(t => t.channels.some(c => String(c.id) === id))?.id : undefined
  useEffect(() => { if (holder) setOpen(o => o.includes(holder) ? o : [...o, holder]) }, [holder, id])
  const toggle = (tid: number) => setOpen(o => o.includes(tid) ? o.filter(x => x !== tid) : [...o, tid])
  const shown = teams.filter(t => !term || t.name.toLowerCase().includes(term.toLowerCase()) || t.channels.some(c => c.name.toLowerCase().includes(term.toLowerCase())))
  const groups: [string, Team[]][] = [...depts.map(d => [d.name, shown.filter(t => t.department_id === d.id)] as [string, Team[]]), ['Other teams', shown.filter(t => !depts.some(d => d.id === t.department_id))]].filter(([, l]) => l.length) as [string, Team[]][]
  const has = !!id || teamSel !== null
  return <div className={'split' + (has ? ' has-cur' : '')}>
    <section className="lpane">
      <div className="lhead"><h2>Teams</h2><button className="icon-btn" title="Create a team" aria-label="Create a team" onClick={() => setCreating(true)}><Icon n="plus" /></button></div>
      <div className="lsearch"><Icon n="search" size={16} /><input type="search" placeholder="Find a team or channel" value={term} onChange={e => setTerm(e.target.value)} /></div>
      <div className="llist">
        {groups.map(([g, list]) => <div key={g}><div className="lsec">{g}</div>{list.map(t => {
          const isOpen = open.includes(t.id) || !!term, unread = t.channels.reduce((a, c) => a + c.unread, 0)
          return <div key={t.id}>
            <div className={'lrow team' + (teamSel === t.id ? ' sel' : '')}>
              <button className="icon-btn" aria-label="Expand" onClick={() => toggle(t.id)}><Icon n={isOpen ? 'chevdown' : 'chevron'} size={16} /></button>
              <button className="tname" onClick={() => { setTeamSel(t.id); nav('/teams'); if (!isOpen) toggle(t.id) }}><GroupBadge icon="building" size={34} /><span className="lt"><b>{t.name}</b><span className="snip">{t.members === 1 ? '1 member' : `${t.members} members`}{t.my_role === 'owner' ? ', you own this team' : ''}</span></span></button>
              {!isOpen && unread > 0 && <em className="ubadge">{unread}</em>}</div>
            {isOpen && t.channels.filter(c => !term || c.name.toLowerCase().includes(term.toLowerCase()) || t.name.toLowerCase().includes(term.toLowerCase())).map(c =>
              <button key={c.id} className={'lrow chan' + (String(c.id) === id ? ' sel' : '') + (c.unread ? ' unread' : '')} onClick={() => { setTeamSel(null); nav('/teams/' + c.id) }}>
                <Icon n="hash" size={16} /><span className="lt"><b>{c.name}{c.removed ? <Icon n="lock" size={13} /> : null}</b></span>{c.unread > 0 && <em className="ubadge">{c.unread}</em>}</button>)}
          </div>
        })}</div>)}
        {!groups.length && <div className="empty"><p>You are not in any team yet.</p><button className="btn sm" onClick={() => setCreating(true)}><Icon n="plus" size={15} /> Create a team</button></div>}
      </div>
    </section>
    <section className="cpane">
      {id ? <ChatView key={id} id={+id} me={me} onBack={() => nav('/teams')} onDirect={cid => nav('/chat/' + cid)} />
        : teamSel !== null ? <div className="scrollpane"><button className="btn ghost sm back-m2" onClick={() => setTeamSel(null)}><Icon n="back" size={16} /> Teams</button><TeamPanel teamId={teamSel} me={me} onChanged={load} onOpen={cid => { setTeamSel(null); nav('/teams/' + cid) }} onGone={() => setTeamSel(null)} /></div>
        : <div className="empty-pane"><Icon n="users" size={40} /><b>Teams and channels</b>Choose a channel to read it, or a team name to see its members.</div>}
    </section>
    {creating && <NewTeam me={me} onClose={() => setCreating(false)} onDone={tid => { setCreating(false); load(); setOpen(o => [...o, tid]); setTeamSel(tid); nav('/teams') }} />}
  </div>
}
