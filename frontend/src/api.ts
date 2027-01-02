// Thin fetch wrapper: Bearer token in localStorage, readable errors.
const TOKEN = 'spr_ws_token'
const USER = 'spr_ws_user'

export type User = { id: number; username: string; name: string; email?: string | null; role: 'superadmin' | 'user'; title?: string | null; department_id?: number | null; pastel_color: string; phone?: string | null; photo?: string | null; is_active?: number; last_seen?: string | null; status_msg?: string | null }
export type Person = { id: number; name: string; pastel_color: string; title?: string | null; username?: string; email?: string | null }
export type Dept = { id: number; name: string; description: string | null; people: number }
export type Channel = { id: number; name: string; description: string | null; unread: number; removed: number }
export type Team = { id: number; name: string; description: string | null; department_id: number | null; my_role: 'owner' | 'member' | null; members: number; channels: Channel[] }
export type TeamMember = Person & { role: 'owner' | 'member' }
export type TeamDetail = Omit<Team, 'members' | 'channels'> & { members: TeamMember[]; can_manage: boolean }
export type ChatItem = {
  id: number; kind: 'channel' | 'group' | 'direct'; name: string; description: string | null; team_id: number | null; removed: number; unread: number
  last: { text: string; at: string; by: string; mine: boolean; sys?: boolean } | null; other?: Person & { last_seen?: string | null; status?: string }; members?: number; pinned?: boolean | number; mute?: number
}
export type ChatInfo = { id: number; kind: 'channel' | 'group' | 'direct'; name: string; description: string | null; team_id: number | null; team_name?: string; removed: number; can_post: boolean; mute?: number; pinned?: boolean | number; other?: Person & { last_seen?: string | null; status?: string; status_msg?: string | null; phone?: string | null }; members?: (Person & { status?: string; last_seen?: string | null })[] }
export type Poll = { options: { text: string; votes: number[] }[]; multi: boolean | number; closed: boolean | number }
export type Msg = {
  id: number; chat_id: number; user_id: number; user_name: string; user_color: string; body: string | null; deleted: number; edited: number; created_at: string
  kind?: string | null; ref?: number | null
  pinned?: boolean; forwarded?: string | null; poll?: Poll | null; chat_name?: string; chat_kind?: string
  reactions: Record<string, number[]>; reply: { id: number; user_name: string; text: string } | null; file: { name: string; size: number; type: string } | null
}
export type Task = {
  id: number; title: string; description: string; created_by: number; creator_name: string; creator_color: string
  due_date: string | null; priority: string; status: 'Open' | 'Closed' | 'Archived'; reopened_at: string | null
  created_at: string; updated_at: string; participants: Person[]; note_count: number; notes?: Note[]
}
export type Note = { id: number; user_id: number; user_name: string; user_color: string; note_text: string; note_type: 'original' | 'reply'; edited: number; created_at: string }
export type Notif = { id: number; task_id: number | null; chat_id?: number | null; meeting_id?: number | null; is_call?: boolean; call_chat_id?: number | null; message: string; is_read: number; created_at: string }
export type Attendee = Person & { response: 'pending' | 'accepted' | 'declined' }
export type Meeting = {
  id: number; title: string; description: string | null; start_at: string; end_at: string; organizer_id: number; organizer_name: string
  chat_id: number | null; chat_name?: string; recurrence: 'none' | 'daily' | 'weekly' | 'monthly'; repeat_until: string | null; cancelled: boolean; live: number; instant?: boolean; audio?: boolean
  my_response?: 'pending' | 'accepted' | 'declined' | 'organizer' | null; attendee_count?: number; attendees?: Attendee[]
  recordings?: { id: number; seconds: number | null; size: number | null; created_at: string; by_name: string }[]; recording_by?: number | null
}
export type PersonHit = Person & { department?: string | null; role?: string; last_seen?: string | null; online?: boolean; status?: string }
export const MAX_FILE = 25 * 1024 * 1024
export const fmtSize = (n: number) => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1) + ' MB'
export const fmtTime = (s: string) => new Date(s).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })
export const fmtDay = (s: string) => {
  const d = new Date(s), t = new Date(), y = new Date(); y.setDate(t.getDate() - 1)
  return d.toDateString() === t.toDateString() ? 'Today' : d.toDateString() === y.toDateString() ? 'Yesterday' : d.toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' })
}
/** Message text without the bold and italic marks, for previews. */
export const plain = (t?: string | null) => (t || '').replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/(?<![A-Za-z0-9_])_([^_\n]+)_(?![A-Za-z0-9_])/g, '$1')
export const shortAgo = (s: string) => {
  const d = new Date(s), t = new Date()
  return d.toDateString() === t.toDateString() ? fmtTime(s) : fmtDay(s)
}
export const roleLabel = (u: { role?: string; title?: string | null }) => u.role === 'superadmin' ? 'Super Admin' : (u.title || 'User')
export const isSA = (u?: { role?: string } | null) => u?.role === 'superadmin'

export const PRIORITIES = ['Low', 'Medium', 'High', 'Urgent']
export const PASTELS = ['#FFDFD3', '#E2F0CB', '#B5EAD7', '#C7CEEA', '#FFFFD1', '#FFDAC1', '#F3D1F4', '#D4F0F0']

export const auth = {
  token: () => localStorage.getItem(TOKEN),
  user: (): User | null => { try { return JSON.parse(localStorage.getItem(USER) || 'null') } catch { return null } },
  set: (t: string, u: User) => { localStorage.setItem(TOKEN, t); localStorage.setItem(USER, JSON.stringify(u)) },
  clear: () => { localStorage.removeItem(TOKEN); localStorage.removeItem(USER) },
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const h: Record<string, string> = {}
  if (body !== undefined) h['Content-Type'] = 'application/json'
  const t = auth.token()
  if (t) h.Authorization = 'Bearer ' + t
  const r = await fetch('/api' + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) })
  if (r.status === 401 && !path.startsWith('/auth/login')) { auth.clear(); (window as any).sprDesktop?.auth?.(''); location.href = '/' ; throw new Error('Session expired') }
  const data = await r.json().catch(() => ({}))
  if (!r.ok) {
    const d = (data as any).detail
    throw new Error(typeof d === 'string' ? d : Array.isArray(d) ? d.map((e: any) => e.msg).join(', ') : 'Something went wrong')
  }
  return data as T
}
export const api = {
  get: <T,>(p: string) => call<T>('GET', p),
  post: <T,>(p: string, b?: unknown) => call<T>('POST', p, b ?? {}),
  put: <T,>(p: string, b?: unknown) => call<T>('PUT', p, b ?? {}),
  del: <T,>(p: string) => call<T>('DELETE', p),
}
/** Where a message or chat lives: channels open inside Teams, everything else in Chat. */
export const chatPath = (c: { id: number; kind?: string }, msg?: number) => (c.kind === 'channel' ? `/teams?chat=${c.id}` : `/chat/${c.id}`) + (msg ? (c.kind === 'channel' ? '&' : '?') + 'm=' + msg : '')
export const qs = (o: Record<string, string | number | undefined>) =>
  Object.entries(o).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&')

export const initials = (n: string) => n.split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase()
export const fmtDate = (s?: string | null) => s ? new Date(s.length === 10 ? s + 'T00:00:00' : s).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'
export const fmtClock = (s: string) => new Date(s).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })
export const toLocalInput = (d: Date) => { const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000); return z.toISOString().slice(0, 16) }
export const fmtDur = (sec: number) => { const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0') }
export const fmtDT = (s: string) => new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })
export const isOverdue = (t: { due_date: string | null; status: string }) => !!t.due_date && t.status === 'Open' && t.due_date < new Date().toISOString().slice(0, 10)

export type CallStatus = { state: 'live' | 'ended' | 'scheduled' | 'cancelled'; call?: boolean; audio?: boolean; title: string; start_at: string | null; end_at: string | null; seconds: number; live: number; recordings: { id: number; seconds: number; size: number }[] }
