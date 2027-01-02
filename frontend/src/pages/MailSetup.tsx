import { useEffect, useState } from 'react'
import { api, User } from '../api'
import { Icon } from '../icons'
import { Err, toast } from '../ui'

type Cfg = { on: boolean; mode: 'graph' | 'smtp' | 'shared'; shared: boolean; shared_ready: boolean; sender: string; tenant: string; client_id: string; host: string; port: number; security: string; user: string; has_secret: boolean; domains: string[] }

export default function MailSetup({ me }: { me: User }) {
  const [c, setC] = useState<Cfg | null>(null), [secret, setSecret] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(''), [to, setTo] = useState(me.email || ''), [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const load = () => api.get<Cfg>('/admin/mail').then(r => { setC({ ...r, mode: r.shared || (!r.on && r.shared_ready) ? 'shared' : r.mode }); setSecret('') }).catch(e => setErr(e.message))
  useEffect(() => { load() }, [])
  if (!c) return <Err e={err} />
  const set = (k: keyof Cfg, v: any) => setC({ ...c, [k]: v })
  const run = async (what: string, f: () => Promise<void>) => { setBusy(what); setErr(''); setResult(null); try { await f() } catch (e: any) { what === 'test' ? setResult({ ok: false, text: e.message }) : setErr(e.message) } finally { setBusy('') } }
  const graph = c.mode === 'graph', shared = c.mode === 'shared'
  const save = () => run('save', async () => { await api.put('/admin/mail', shared ? { mode: 'shared', sender: c.sender } : { mode: c.mode, sender: c.sender, tenant: c.tenant, client_id: c.client_id, host: c.host, port: +c.port || 0, security: c.security, user: c.user, secret: secret || null }); await load(); toast('Saved') })
  return <>
    <div className="page-head"><div><h1>E-mail</h1><p className="sub">New people get their sign-in details by e-mail, and anyone can sign in with a code sent to their {c.domains.map(d => '@' + d).join(' or ')} address.</p></div>
      <div className="actions"><span className={'badge ' + (c.on ? 'ok' : 'warn')}>{c.on ? 'On' : 'Not set up'}</span></div></div>
    <form className="card mailset" onSubmit={e => { e.preventDefault(); save() }}>
      <Err e={err} />
      <div className="chiprow" role="group" aria-label="How mail is sent">
        {(c.shared_ready || shared) && <button type="button" className={'fchip' + (shared ? ' on' : '')} aria-pressed={shared} onClick={() => set('mode', 'shared')}>Same as the Purchase app</button>}
        <button type="button" className={'fchip' + (graph ? ' on' : '')} aria-pressed={graph} onClick={() => set('mode', 'graph')}>Microsoft 365 app</button>
        <button type="button" className={'fchip' + (c.mode === 'smtp' ? ' on' : '')} aria-pressed={c.mode === 'smtp'} onClick={() => set('mode', 'smtp')}>Mail server (SMTP)</button></div>
      <p className="mute">{shared ? 'Uses the Microsoft 365 connection the Purchase app already has on this server, so there is nothing else to fill in. Mail is sent from the address below.' : graph ? 'In Microsoft Entra, register an app, give it the Mail.Send application permission with admin consent, and create a client secret. Limit the app to the sender mailbox.' : 'Use a mailbox that allows SMTP sign-in, or an office mail relay. Microsoft is switching off SMTP sign-in with a password, so for a Microsoft 365 mailbox use the Microsoft 365 app. Leave the mailbox name empty for a relay without a password.'}</p>
      <label>Send from<input type="email" required value={c.sender} placeholder={'no-reply@' + c.domains[0]} onChange={e => set('sender', e.target.value)} /></label>
      {shared ? null : graph ? <>
        <div className="grid2"><label>Tenant ID<input required value={c.tenant} autoComplete="off" onChange={e => set('tenant', e.target.value.trim())} /></label>
          <label>Application (client) ID<input required value={c.client_id} autoComplete="off" onChange={e => set('client_id', e.target.value.trim())} /></label></div></> : <>
        <div className="grid2"><label>Mail server<input required value={c.host} onChange={e => set('host', e.target.value.trim())} /></label>
          <div className="grid2"><label>Port<input required inputMode="numeric" value={c.port} onChange={e => set('port', e.target.value.replace(/\D/g, ''))} /></label>
            <label>Security<select value={c.security} onChange={e => set('security', e.target.value)}><option value="starttls">STARTTLS</option><option value="ssl">SSL</option><option value="">None</option></select></label></div></div>
        <label>Mailbox name<input value={c.user} autoComplete="off" onChange={e => set('user', e.target.value)} /></label></>}
      {!shared && <label>{graph ? 'Client secret' : 'Mailbox password'}<input type="password" autoComplete="new-password" value={secret} placeholder={c.has_secret ? 'Saved. Type a new one to change it' : ''} onChange={e => setSecret(e.target.value)} /></label>}
      <div className="row"><button className="btn" disabled={!!busy}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
        {c.on && <button type="button" className="btn danger" disabled={!!busy} onClick={() => confirm('Turn off e-mail? New people will not get their sign-in details, and everyone must use a username and password.') && run('off', async () => { await api.del('/admin/mail'); await load(); toast('Turned off') })}>Turn off</button>}</div>
    </form>
    {c.on && <form className="card mailset" onSubmit={e => { e.preventDefault(); run('test', async () => { await api.post('/admin/mail/test', { email: to }); setResult({ ok: true, text: `Test mail sent to ${to}. Check that it arrives in the inbox.` }) }) }}>
      <h2>Send a test</h2>
      <div className="row"><input type="email" required aria-label="Send the test to" placeholder={'name@' + c.domains[0]} value={to} onChange={e => setTo(e.target.value)} style={{ flex: 1, minWidth: 200 }} /><button className="btn ghost" disabled={!!busy}><Icon n="mail" size={16} /> {busy === 'test' ? 'Sending…' : 'Send test'}</button></div>
      {result && (result.ok ? <p role="status"><span className="badge ok">Sent</span> {result.text}</p> : <Err e={result.text} />)}</form>}
  </>
}
