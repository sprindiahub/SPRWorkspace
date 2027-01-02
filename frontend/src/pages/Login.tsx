import { useEffect, useRef, useState } from 'react'
import { api, auth, User } from '../api'
import { Err } from '../ui'

type In = { token: string; user: User; new?: boolean }

/** Company e-mail and a one-time code; username and password stay available (and are all there is until mail is set up). */
export default function Login({ onIn }: { onIn: (u: User) => void }) {
  const [step, setStep] = useState<'load' | 'email' | 'code' | 'password'>('load'), [mail, setMail] = useState(false), [domains, setDomains] = useState<string[]>([])
  const [email, setEmail] = useState(localStorage.getItem('spr_last_email') || ''), [code, setCode] = useState(''), [left, setLeft] = useState(0)
  const [username, setU] = useState(''), [password, setP] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  const sending = useRef(false)
  useEffect(() => {
    api.get<{ email: boolean; domains: string[] }>('/auth/options').then(o => { setMail(o.email); setDomains(o.domains); setStep(o.email ? 'email' : 'password') }).catch(() => setStep('password'))
  }, [])
  useEffect(() => { if (left > 0) { const t = setTimeout(() => setLeft(left - 1), 1000); return () => clearTimeout(t) } }, [left])

  const run = async (f: () => Promise<void>) => {
    if (sending.current) return
    sending.current = true; setBusy(true); setErr('')
    try { await f() } catch (x: any) { setErr(x.message) } finally { sending.current = false; setBusy(false) }
  }
  const enter = (r: In) => { auth.set(r.token, r.user); onIn(r.user) }
  const ask = () => run(async () => {
    const r = await api.post<{ wait: number }>('/auth/code', { email })
    localStorage.setItem('spr_last_email', email.trim()); setCode(''); setLeft(r.wait); setStep('code')
  })
  const check = (c: string) => run(async () => {
    try { enter(await api.post<In>('/auth/code/verify', { email, code: c })) } catch (x) { setCode(''); throw x }
  })
  const type = (v: string) => { const c = v.replace(/\D/g, '').slice(0, 6); setCode(c); if (c.length === 6) check(c) }
  const go = (s: typeof step) => { setErr(''); setStep(s) }
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (step === 'email') ask()
    else if (step === 'code') { if (code.length === 6) check(code) }
    else if (step === 'password') run(async () => enter(await api.post<In>('/auth/login', { username, password })))
  }

  return <div className="login">
    <div className="login-art"><img className="logo-img big" src="/spr_logo_white.png" alt="SPR" /><h1>SPR Workspace</h1><p>Chat, teams and tasks for the whole organisation, in one secure in-office workspace.</p></div>
    <form className="login-card" onSubmit={submit} aria-busy={busy}>
      {step === 'load' && <p className="mute">Loading…</p>}
      {step === 'email' && <>
        <div><h1>Sign in</h1><p className="mute">We will e-mail you a code. You do not need a password.</p></div>
        <Err e={err} />
        <label>Company e-mail<input type="email" autoFocus value={email} autoCapitalize="none" autoCorrect="off" autoComplete="email" placeholder={'name@' + (domains[0] || '')} onChange={e => setEmail(e.target.value)} />
          <small className="mute">Only {domains.map(d => '@' + d).join(' and ')} addresses can sign in.</small></label>
        <button className="btn" disabled={busy || !email.includes('@')}>{busy ? 'Sending…' : 'Send code'}</button>
        <button type="button" className="login-link" onClick={() => go('password')}>Use username and password</button></>}
      {step === 'code' && <>
        <div><h1>Enter the code</h1><p className="mute">Sent to <b>{email.trim()}</b>. It works for 10 minutes.</p></div>
        <Err e={err} />
        <label>6-digit code<input className="login-code" autoFocus inputMode="numeric" autoComplete="one-time-code" value={code} readOnly={busy} onChange={e => type(e.target.value)} /></label>
        <button className="btn" disabled={busy || code.length < 6}>{busy ? 'Checking…' : 'Sign in'}</button>
        <div className="login-links"><button type="button" className="login-link" disabled={left > 0 || busy} onClick={ask}>{left > 0 ? `Send again in ${left}s` : 'Send a new code'}</button>
          <button type="button" className="login-link" onClick={() => go('email')}>Change e-mail</button></div></>}
      {step === 'password' && <>
        <div><h1>Sign in</h1><p className="mute">Use your username and password.</p></div>
        <Err e={err} />
        <label>Username<input value={username} autoCapitalize="none" autoCorrect="off" onChange={e => setU(e.target.value)} autoComplete="username" /></label>
        <label>Password<input type="password" value={password} onChange={e => setP(e.target.value)} autoComplete="current-password" /></label>
        <button className="btn" disabled={busy || !username || !password}>{busy ? 'Signing in…' : 'Sign in'}</button>
        {mail && <button type="button" className="login-link" onClick={() => go('email')}>Get a code by e-mail instead</button>}</>}
      {step !== 'load' && <p className="mute login-note">You stay signed in on this device until you sign out.</p>}
    </form></div>
}
