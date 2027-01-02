import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, fmtDate, fmtDT, isOverdue, Person, PRIORITIES, qs, Task, User } from '../api'
import { Avatar, Avatars, Err, Modal, Prio, Status, toast } from '../ui'
import { Icon } from '../icons'

export function TaskModal({ task, people, me, onClose, onSaved }: { task?: Task; people: Person[]; me: User; onClose: () => void; onSaved: (id?: number) => void }) {
  const [title, setTitle] = useState(task?.title || ''), [desc, setDesc] = useState(task?.description || '')
  const [due, setDue] = useState(task?.due_date || ''), [pr, setPr] = useState(task?.priority || 'Medium')
  const [sel, setSel] = useState<number[]>([]), [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true); setErr('')
    try {
      const body = { title, description: desc, due_date: due || null, priority: pr, assigned_employees: sel }
      if (task) { await api.put(`/tasks/${task.id}`, body); toast('Task updated'); onSaved() }
      else { const r = await api.post<{ taskId: number }>('/tasks', body); toast('Task created'); onSaved(r.taskId) }
    } catch (e: any) { setErr(e.message); setBusy(false) }
  }
  return <Modal title={task ? 'Edit task' : 'New task'} onClose={onClose}>
    <Err e={err} />
    <label>Title<input value={title} onChange={e => setTitle(e.target.value)} autoFocus /></label>
    {!task && <label>Description<textarea rows={4} value={desc} onChange={e => setDesc(e.target.value)} /></label>}
    <div className="grid2"><label>Due date<input type="date" value={due} onChange={e => setDue(e.target.value)} /></label>
      <label>Priority<select value={pr} onChange={e => setPr(e.target.value)}>{PRIORITIES.map(p => <option key={p}>{p}</option>)}</select></label></div>
    {!task && <div><label>Assign to</label><div className="pcheck">
      {people.filter(p => p.id !== me.id).map(p => <label key={p.id} className={sel.includes(p.id) ? 'on' : ''}>
        <input type="checkbox" checked={sel.includes(p.id)} onChange={() => setSel(s => s.includes(p.id) ? s.filter(x => x !== p.id) : [...s, p.id])} /><Avatar p={p} />{p.name}</label>)}</div></div>}
    <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={busy || !title.trim()} onClick={save}>{task ? 'Save' : 'Create task'}</button></div>
  </Modal>
}

export default function Workspace({ user }: { user: User }) {
  const { id } = useParams(), nav = useNavigate(), [sp, setSp] = useSearchParams()
  const [tasks, setTasks] = useState<Task[]>([]), [people, setPeople] = useState<Person[]>([]), [loading, setLoading] = useState(true)
  const [cur, setCur] = useState<Task | null>(null), [reply, setReply] = useState(''), [err, setErr] = useState('')
  const [modal, setModal] = useState<'new' | 'edit' | null>(sp.get('new') ? 'new' : null), [addP, setAddP] = useState('')
  const [showF, setShowF] = useState(false), [editing, setEditing] = useState<{ id: number; text: string } | null>(null)
  const [f, setF] = useState({ search: '', status: sp.get('status') || 'Open', priority: '', time: '', sort: sp.get('sort') || '' })
  const set = (k: string, v: string) => setF(o => ({ ...o, [k]: v }))

  const loadList = useCallback(() => api.get<{ tasks: Task[] }>('/tasks?' + qs({ ...f, status: f.status === 'All' ? '' : f.status })).then(r => setTasks(r.tasks)).finally(() => setLoading(false)), [f])
  const loadCur = useCallback(() => id ? api.get<{ task: Task }>(`/tasks/${id}`).then(r => setCur(r.task)).catch(e => { setCur(null); setErr(e.message) }) : setCur(null), [id])
  useEffect(() => { const t = setTimeout(loadList, f.search ? 250 : 0); return () => clearTimeout(t) }, [loadList])
  useEffect(() => { setErr(''); loadCur() }, [loadCur])
  useEffect(() => { api.get<{ users: Person[] }>('/users').then(r => setPeople(r.users.filter((u: any) => u.is_active !== 0))) }, [])
  useEffect(() => { if (sp.get('new')) setSp({}, { replace: true }) }, [])
  useEffect(() => { const t = setInterval(() => { loadCur() }, 15000); return () => clearInterval(t) }, [loadCur])
  useEffect(() => { const t = document.querySelector('.thread'); if (t) t.scrollTop = t.scrollHeight }, [cur?.notes?.length, id])
  useEffect(() => { document.body.classList.toggle('in-thread', !!id); return () => document.body.classList.remove('in-thread') }, [id])
  const refresh = () => { loadList(); loadCur() }
  const run = async (fn: () => Promise<unknown>, ok?: string) => { setErr(''); try { await fn(); if (ok) toast(ok); refresh() } catch (e: any) { setErr(e.message) } }

  const canManage = cur && (user.role === 'superadmin' || cur.created_by === user.id)
  const send = () => run(async () => { await api.post(`/tasks/${id}/notes`, { note_text: reply }); setReply('') })
  const partIds = cur ? [cur.created_by, ...cur.participants.map(p => p.id)] : []

  return <div className="page" style={{ maxWidth: 'none' }}>
    <div className="page-head hide-m"><div><h1>Workspace</h1><p className="sub">Tasks and their conversations</p></div><button className="btn" onClick={() => setModal('new')}>＋ New task</button></div>
    <h1 className="show-m m-title">Tasks</h1>
    <div className={'ws' + (id ? ' has-cur' : '')}>
      <section>
        <div className="ws-head">
          <input type="search" placeholder="Search title, notes, people…" value={f.search} onChange={e => set('search', e.target.value)} />
          <div className="chiprow">{[['Open', 'Open'], ['Assigned', 'Assigned to me'], ['Created', 'Created by me'], ['Reopened', 'Reopened'], ['Closed', 'Closed'], ['All', 'All']].map(([v, l]) =>
            <button key={v} className={'fchip' + (f.status === v ? ' on' : '')} onClick={() => set('status', v)}>{l}</button>)}
            <button className={'fchip' + (showF || f.priority || f.time || f.sort ? ' on' : '')} onClick={() => setShowF(!showF)}>⚙ Filters</button></div>
          {showF && <div className="row filt">
            <select value={f.priority} onChange={e => set('priority', e.target.value)}><option value="">Any priority</option>{PRIORITIES.map(p => <option key={p}>{p}</option>)}</select>
            <select value={f.time} onChange={e => set('time', e.target.value)}><option value="">Any time</option><option value="7d">Last 7 days</option><option value="30d">Last 30 days</option><option value="3m">Last 3 months</option></select>
            <select value={f.sort} onChange={e => set('sort', e.target.value)}><option value="">Recently updated</option><option value="oldest">Oldest</option><option value="due_soon">Due soon</option><option value="priority">Priority</option><option value="title_asc">Title A–Z</option><option value="title_desc">Title Z–A</option></select>
          </div>}</div>
        <div className="ws-list">
          {loading ? <div className="empty">Loading…</div> : tasks.length === 0 ? <div className="empty">No tasks match.</div> : tasks.map(t =>
            <div key={t.id} className={'titem' + (String(t.id) === id ? ' sel' : '')} onClick={() => nav(`/workspace/${t.id}`)}>
              <b>{t.title}</b>
              <div className="meta"><Prio v={t.priority} /><Status v={t.status} />{t.due_date && <span className={isOverdue(t) ? 'neg' : ''}>Due {fmtDate(t.due_date)}</span>}<span><Icon n="chat" size={13} /> {t.note_count}</span></div>
              <div className="meta" style={{ marginTop: 6 }}><Avatar p={{ name: t.creator_name, pastel_color: t.creator_color }} /> {t.creator_name} <Avatars list={t.participants} /></div>
            </div>)}
        </div>
      </section>
      <section>
        {!id ? <div className="center">Select a task to open its thread</div> : !cur ? <div className="center">{err || 'Loading…'}</div> : <>
          <div className="tdetail-head">
            <div className="row tt" style={{ justifyContent: 'space-between' }}>
              <div className="row" style={{ gap: 6, flexWrap: 'nowrap', minWidth: 0 }}><button className="icon-btn back" aria-label="Back" onClick={() => nav('/workspace')}>‹</button>
                <h2 style={{ fontSize: 18, margin: 0 }}>{cur.title}</h2></div>
              <div className="row acts">
                <button className="btn ghost sm" onClick={() => setModal('edit')}>Edit</button>
                {cur.status === 'Open' ? <button className="btn ghost sm" onClick={() => run(() => api.put(`/tasks/${cur.id}/close`), 'Task closed')}>Close</button>
                  : <button className="btn ghost sm" onClick={() => run(() => api.put(`/tasks/${cur.id}/reopen`), 'Task reopened')}>Reopen</button>}
                {user.role === 'superadmin' && cur.status !== 'Archived' && <button className="btn danger sm" onClick={() => confirm('Archive this task?') && run(() => api.put(`/tasks/${cur.id}/archive`), 'Archived')}>Archive</button>}
              </div></div>
            <div className="chips"><Prio v={cur.priority} /><Status v={cur.status} />
              <span className={isOverdue(cur) ? 'badge err' : 'mute'}>Due {fmtDate(cur.due_date)}</span>
              {cur.reopened_at && <span className="badge warn">Reopened</span>}</div>
            <div className="chips"><span className="mute">People:</span>
              <span className="chip" style={{ background: cur.creator_color }}><Avatar p={{ name: cur.creator_name, pastel_color: cur.creator_color }} />{cur.creator_name} (owner)</span>
              {cur.participants.map(p => <span key={p.id} className="chip" style={{ background: p.pastel_color }}><Avatar p={p} />{p.name}
                {canManage && <button title="Remove" onClick={() => run(() => api.del(`/tasks/${cur.id}/participants/${p.id}`))}>×</button>}</span>)}
              {canManage && <><select value={addP} className="addp" onChange={e => { const v = e.target.value; setAddP(''); if (v) run(() => api.post(`/tasks/${cur.id}/participants`, { user_id: +v }), 'Person added') }}>
                <option value="">Add person</option>{people.filter(p => !partIds.includes(p.id)).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></>}
            </div>
            <Err e={err} />
          </div>
          <div className="thread">
            {cur.notes!.map(n => {
              const mine = n.user_id === user.id
              return <div key={n.id} className={'note' + (n.note_type === 'original' ? ' original' : '') + (mine ? ' mine' : '')} style={{ background: n.user_color }}>
                <div className="who">{n.user_name}{n.note_type === 'original' && ' (original)'}<span>{fmtDT(n.created_at)}{n.edited ? ', edited' : ''}</span></div>
                {editing?.id === n.id ? <>
                  <textarea rows={3} value={editing.text} onChange={e => setEditing({ id: n.id, text: e.target.value })} />
                  <div className="row" style={{ marginTop: 6 }}><button className="btn sm" onClick={() => run(async () => { await api.put(`/tasks/notes/${n.id}`, { note_text: editing.text }); setEditing(null) })}>Save</button><button className="btn ghost sm" onClick={() => setEditing(null)}>Cancel</button></div></>
                  : <div className="txt">{n.note_text}</div>}
                {(mine || user.role === 'superadmin') && editing?.id !== n.id && <button className="ed" onClick={() => setEditing({ id: n.id, text: n.note_text })}>edit</button>}
              </div>
            })}
          </div>
          {cur.status === 'Archived' ? <div className="compose mute">This task is archived.</div> :
            <div className="compose"><textarea rows={1} placeholder="Write a reply…" value={reply} onChange={e => setReply(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && reply.trim()) send() }} />
              <button className="btn send" disabled={!reply.trim()} onClick={send} aria-label="Send">Send ➤</button></div>}
        </>}
      </section>
    </div>
    {!id && <button className="fab" onClick={() => setModal('new')} aria-label="New task"><Icon n="plus" size={24} /></button>}
    {modal === 'new' && <TaskModal people={people} me={user} onClose={() => setModal(null)} onSaved={tid => { setModal(null); loadList(); if (tid) nav(`/workspace/${tid}`) }} />}
    {modal === 'edit' && cur && <TaskModal task={cur} people={people} me={user} onClose={() => setModal(null)} onSaved={() => { setModal(null); refresh() }} />}
  </div>
}
