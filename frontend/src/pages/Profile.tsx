import { useRef, useState } from 'react'
import { api, auth, roleLabel, User } from '../api'
import { Err, Modal, Ava, toast, setPhotos } from '../ui'

// Shrinks the chosen picture to a 320px square JPEG before upload so it is small and loads fast everywhere.
async function shrink(f: File): Promise<Blob> {
  const url = URL.createObjectURL(f)
  const img = await new Promise<HTMLImageElement>((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('That file is not a picture')); i.src = url })
  const s = Math.min(img.width, img.height), c = document.createElement('canvas')
  c.width = c.height = 320
  c.getContext('2d')!.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 320, 320)
  URL.revokeObjectURL(url)
  return await new Promise<Blob>((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('Could not read the picture')), 'image/jpeg', 0.88))
}

export default function Profile({ user, onUser, onClose }: { user: User; onUser: (u: User) => void; onClose: () => void }) {
  const [name, setName] = useState(user.name), [title, setTitle] = useState(user.title || ''), [phone, setPhone] = useState(user.phone || '')
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const apply = async (u: User) => { auth.set(auth.token()!, u); onUser(u); setPhotos(await api.get<Record<string, string>>('/people/photos').catch(() => ({}))) }
  const pick = async (f?: File) => {
    if (!f) return
    setErr(''); setBusy(true)
    try {
      const fd = new FormData(); fd.append('file', await shrink(f), 'photo.jpg')
      const r = await fetch('/api/auth/photo', { method: 'POST', headers: { Authorization: 'Bearer ' + auth.token() }, body: fd })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(typeof d.detail === 'string' ? d.detail : 'Could not upload the picture')
      await apply(d.user); toast('Photo updated')
    } catch (e: any) { setErr(e.message) } finally { setBusy(false) }
  }
  const drop = async () => { setBusy(true); try { await apply((await api.del<{ user: User }>('/auth/photo')).user); toast('Photo removed') } catch (e: any) { setErr(e.message) } finally { setBusy(false) } }
  const save = async () => {
    setErr(''); setBusy(true)
    try { await apply((await api.put<{ user: User }>('/auth/profile', { name, title, phone })).user); toast('Profile saved'); onClose() } catch (e: any) { setErr(e.message) } finally { setBusy(false) }
  }
  return <Modal title="My profile" onClose={onClose}>
    <div className="row" style={{ gap: 16, margin: '14px 0' }}>
      <Ava p={user} size={84} />
      <div className="col" style={{ gap: 8 }}>
        <input ref={file} type="file" accept="image/*" hidden onChange={e => { pick(e.target.files?.[0]); e.target.value = '' }} />
        <button className="btn sm" disabled={busy} onClick={() => file.current?.click()}>Change photo</button>
        {user.photo && <button className="btn sm ghost" disabled={busy} onClick={drop}>Remove photo</button>}
      </div>
    </div>
    <Err e={err} />
    <label>Full name<input value={name} onChange={e => setName(e.target.value)} /></label>
    <label>Job title<input value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Accounts Manager" /></label>
    <label>Phone<input value={phone} onChange={e => setPhone(e.target.value)} inputMode="tel" placeholder="+91" /></label>
    <label>E-mail<input value={user.email || ''} disabled /></label>
    <label>Username and role<input value={`${user.username} · ${roleLabel(user)}`} disabled /></label>
    <small className="mute">E-mail, username and role are managed by the Super Admin.</small>
    <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
      <button className="btn ghost" onClick={onClose}>Cancel</button>
      <button className="btn" disabled={busy || name.trim().length < 2} onClick={save}>Save</button>
    </div>
  </Modal>
}
