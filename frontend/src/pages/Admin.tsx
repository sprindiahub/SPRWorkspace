import { useCallback, useEffect, useState } from 'react'
import { api, Dept, fmtDT, PASTELS, roleLabel, User } from '../api'
import { Icon } from '../icons'
import { Ava, Err, isOnline, Modal, toast } from '../ui'
import MailSetup from './MailSetup'

type Row = User & { created_at?: string }
const blank = { id: 0, name: '', username: '', email: '', password: '', role: 'user', title: '', department_id: '', pastel_color: PASTELS[0], is_active: true }
type Mailed = { mail: string; mail_error?: string }
const mailNote = (r: Mailed, email: string, what: string) => r.mail === 'sent' ? `${what} were e-mailed to ${email}.` : `${what} were not e-mailed. ${r.mail === 'not_configured' ? 'E-mail is not set up yet. Open the E-mail tab to turn it on.' : r.mail === 'no_email' ? 'This person has no e-mail address.' : r.mail_error || 'The mail could not be sent.'} Give them the details yourself for now, or set a new password later to send it again.`

function UserModal({ init, depts, onClose, onDone }: { init: typeof blank; depts: Dept[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState(init), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [done, setDone] = useState<Mailed | null>(null), isNew = !init.id
  const set = (k: string, v: any) => setF(o => ({ ...o, [k]: v }))
  const save = async () => {
    setBusy(true); setErr('')
    try {
      const body = { name: f.name, username: f.username, email: f.email || null, role: f.role, title: f.title || null, department_id: f.department_id ? +f.department_id : null, pastel_color: f.pastel_color, is_active: f.is_active }
      if (isNew) {
        const r = await api.post<Mailed>('/users', { ...body, password: f.password })
        if (r.mail !== 'sent') { setDone(r); return }
        toast(`${f.name} added. Sign-in details e-mailed to ${f.email}`)
      } else { await api.put(`/users/${f.id}`, body); toast('Saved') }
      onDone()
    } catch (e: any) { setErr(e.message) } finally { setBusy(false) }
  }
  if (done) return <Modal title={`${f.name} was added`} onClose={onDone}><Err e={mailNote(done, f.email, 'Their sign-in details')} />
    <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={onDone}>Done</button></div></Modal>
  return <Modal title={isNew ? 'Add a person' : 'Edit person'} onClose={onClose}>
    <Err e={err} />
    <label>Full name<input value={f.name} onChange={e => set('name', e.target.value)} /></label>
    <label>E-mail address<input type="email" value={f.email} onChange={e => set('email', e.target.value)} required={isNew} placeholder="name@sprindia.com" /></label>
    <div className="grid2"><label>Username<input value={f.username} autoCapitalize="none" onChange={e => set('username', e.target.value)} /></label>
      {isNew && <label>Password<input type="text" value={f.password} onChange={e => set('password', e.target.value)} placeholder="8+ characters, letters and numbers" /></label>}</div>
    <div className="grid2"><label>Job title<input value={f.title} onChange={e => set('title', e.target.value)} placeholder="e.g. Accounts Manager" /></label>
      <label>Department<select value={f.department_id} onChange={e => set('department_id', e.target.value)}><option value="">None</option>{depts.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label></div>
    <div className="grid2"><label>Access<select value={f.role} onChange={e => set('role', e.target.value)}><option value="user">User</option><option value="superadmin">Super Admin</option></select></label>
      {!isNew && <label>Status<select value={f.is_active ? '1' : '0'} onChange={e => set('is_active', e.target.value === '1')}><option value="1">Active</option><option value="0">Deactivated</option></select></label>}</div>
    <div><label>Colour</label><div className="row" style={{ gap: 6 }}>{PASTELS.map(c => <button key={c} type="button" aria-label={c} className={'swatch' + (f.pastel_color === c ? ' on' : '')} style={{ background: c }} onClick={() => set('pastel_color', c)} />)}</div></div>
    {isNew && <p className="mute">They get an e-mail with the address of the app, their username and this password.</p>}
    <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={busy || !f.name.trim() || !f.username.trim() || (isNew && (!f.password || !f.email.trim()))} onClick={save}>{isNew ? (busy ? 'Adding…' : 'Add person') : 'Save changes'}</button></div>
  </Modal>
}

function People({ me }: { me: User }) {
  const [users, setUsers] = useState<Row[]>([]), [depts, setDepts] = useState<Dept[]>([]), [edit, setEdit] = useState<typeof blank | null>(null), [term, setTerm] = useState(''), [pw, setPw] = useState<Row | null>(null), [npw, setNpw] = useState(''), [perr, setPerr] = useState('')
  const load = useCallback(() => { api.get<{ users: Row[] }>('/users').then(r => setUsers(r.users)); api.get<{ departments: Dept[] }>('/departments').then(r => setDepts(r.departments)) }, [])
  useEffect(load, [load])
  const list = users.filter(u => (u.name + u.username + (u.email || '') + (u.title || '')).toLowerCase().includes(term.toLowerCase()))
  const dn = (id?: number | null) => depts.find(d => d.id === id)?.name || '—'
  return <>
    <div className="page-head"><div><h1>People</h1><p className="sub">Anyone with a company e-mail can sign in by code and appears here. You can also add people, set passwords and control access.</p></div>
      <div className="actions"><input type="search" placeholder="Search people" value={term} onChange={e => setTerm(e.target.value)} /><button className="btn" onClick={() => setEdit(blank)}><Icon n="plus" size={16} /> Add person</button></div></div>
    <div className="card flush"><div className="scroll"><table className="stack"><thead><tr><th>Person</th><th>E-mail</th><th>Username</th><th>Department</th><th>Access</th><th>Status</th><th /></tr></thead>
      <tbody>{list.map(u => <tr key={u.id}>
        <td className="ttl"><span className="row" style={{ gap: 10, flexWrap: 'nowrap' }}><Ava p={u} size={36} online={isOnline(u.last_seen)} /><span><b>{u.name}</b><br /><small className="mute">{u.title || 'No title'}</small></span></span></td>
        <td data-l="E-mail">{u.email || '—'}</td><td data-l="Username"><code>{u.username}</code></td><td data-l="Department">{dn(u.department_id)}</td>
        <td data-l="Access"><span className={'badge ' + (u.role === 'superadmin' ? 'warn' : 'mute')}>{roleLabel({ role: u.role })}</span></td>
        <td data-l="Status"><span className={'badge ' + (u.is_active ? 'ok' : 'err')}>{u.is_active ? 'Active' : 'Deactivated'}</span></td>
        <td className="nowrap acts-c"><button className="btn ghost sm" onClick={() => setEdit({ ...blank, id: u.id, name: u.name, username: u.username, email: u.email || '', role: u.role, title: u.title || '', department_id: u.department_id ? String(u.department_id) : '', pastel_color: u.pastel_color, is_active: !!u.is_active, password: '' })}><Icon n="edit" size={14} /> Edit</button>{' '}
          <button className="btn ghost sm" onClick={() => { setPw(u); setNpw(''); setPerr('') }}><Icon n="key" size={14} /> Password</button>
          {u.id !== me.id && u.is_active ? <> <button className="btn danger sm" onClick={() => confirm(`Deactivate ${u.name}? They will be signed out and cannot sign in again until you reactivate them.`) && api.del(`/users/${u.id}`).then(() => { toast('Deactivated'); load() }).catch(e => toast(e.message))}>Deactivate</button></> : null}</td></tr>)}</tbody></table></div></div>
    {edit && <UserModal init={edit} depts={depts} onClose={() => setEdit(null)} onDone={() => { setEdit(null); load() }} />}
    {pw && <Modal title={`New password for ${pw.name}`} onClose={() => setPw(null)}><Err e={perr} />
      <label>New password<input type="text" value={npw} onChange={e => setNpw(e.target.value)} placeholder="8+ characters, letters and numbers" /></label>
      <p className="mute">They are signed out everywhere and must use this password next time. {pw.email ? `It is e-mailed to ${pw.email}.` : 'They have no e-mail address, so give it to them yourself.'}</p>
      <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn ghost" onClick={() => setPw(null)}>Cancel</button>
        <button className="btn" disabled={!npw} onClick={() => api.put<Mailed>(`/users/${pw.id}/reset-password`, { password: npw }).then(r => { if (r.mail === 'sent' || r.mail === 'no_email') { toast(r.mail === 'sent' ? 'Password changed and e-mailed' : 'Password changed'); setPw(null) } else { setNpw(''); setPerr('The password was changed. ' + mailNote(r, pw.email || '', 'The new details')) } }).catch(e => setPerr(e.message))}>Change password</button></div></Modal>}
  </>
}

function Departments() {
  const [list, setList] = useState<Dept[]>([]), [name, setName] = useState(''), [desc, setDesc] = useState('')
  const load = useCallback(() => api.get<{ departments: Dept[] }>('/departments').then(r => setList(r.departments)), [])
  useEffect(() => { load() }, [load])
  const run = (p: Promise<any>, ok: string) => p.then(() => { toast(ok); load() }).catch(e => toast(e.message))
  return <>
    <div className="page-head"><div><h1>Departments</h1><p className="sub">Group people by department. Teams are created under a department.</p></div></div>
    <div className="card"><div className="row"><input placeholder="Department name" value={name} onChange={e => setName(e.target.value)} style={{ flex: 1 }} /><input placeholder="Description (optional)" value={desc} onChange={e => setDesc(e.target.value)} style={{ flex: 2 }} />
      <button className="btn" disabled={!name.trim()} onClick={() => run(api.post('/departments', { name, description: desc }), 'Department added').then(() => { setName(''); setDesc('') })}><Icon n="plus" size={16} /> Add</button></div></div>
    <div className="card flush">{list.map(d => <div key={d.id} className="prow" style={{ padding: '14px 18px', borderTop: '1px solid var(--line)' }}>
      <span className="ava gbadge" style={{ width: 40, height: 40 }}><Icon n="building" size={20} /></span><span><b>{d.name}</b><small>{d.description || 'No description'}, {d.people} {d.people === 1 ? 'person' : 'people'}</small></span>
      <span className="row" style={{ marginLeft: 'auto', gap: 0 }}>
        <button className="icon-btn" title="Rename" aria-label="Rename" onClick={() => { const n = prompt('Department name', d.name); if (n?.trim()) run(api.put(`/departments/${d.id}`, { name: n, description: d.description || '' }), 'Saved') }}><Icon n="edit" size={17} /></button>
        <button className="icon-btn" title="Delete" aria-label="Delete" onClick={() => confirm(`Delete department "${d.name}"?`) && run(api.del(`/departments/${d.id}`), 'Deleted')}><Icon n="trash" size={17} /></button></span></div>)}
      {!list.length && <div className="empty">No departments yet.</div>}</div>
  </>
}

function Audit() {
  const [log, setLog] = useState<{ id: number; action: string; details: string | null; created_at: string; user_name: string | null }[]>([])
  useEffect(() => { api.get<{ log: any[] }>('/audit').then(r => setLog(r.log)) }, [])
  return <>
    <div className="page-head"><div><h1>Audit log</h1><p className="sub">Who changed what, most recent first.</p></div></div>
    <div className="card flush"><div className="scroll"><table><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Details</th></tr></thead>
      <tbody>{log.map(l => <tr key={l.id}><td className="nowrap">{fmtDT(l.created_at)}</td><td>{l.user_name || '—'}</td><td><code>{l.action}</code></td><td className="wrap-narr">{l.details}</td></tr>)}
        {!log.length && <tr><td colSpan={4} className="empty">Nothing recorded yet.</td></tr>}</tbody></table></div></div>
  </>
}

export default function Admin({ me }: { me: User }) {
  const [tab, setTab] = useState<'people' | 'departments' | 'mail' | 'audit'>('people')
  return <div className="page">
    <div className="chiprow" style={{ marginBottom: 16 }}>{([['people', 'People'], ['departments', 'Departments'], ['mail', 'E-mail'], ['audit', 'Audit log']] as const).map(([k, l]) => <button key={k} className={'fchip' + (tab === k ? ' on' : '')} onClick={() => setTab(k)}>{l}</button>)}</div>
    {tab === 'people' ? <People me={me} /> : tab === 'departments' ? <Departments /> : tab === 'mail' ? <MailSetup me={me} /> : <Audit />}
  </div>
}
