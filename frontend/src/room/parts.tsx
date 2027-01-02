// Small pieces of the call screen: video and audio elements, one tile, the share dialog and the device dialog.
import { ReactNode, useEffect, useRef, useState } from 'react'
import { Icon } from '../icons'
import { Ava } from '../ui'

export const prefs = {
  get: (k: 'cam' | 'mic' | 'out') => { try { return localStorage.getItem('spr-dev-' + k) || '' } catch { return '' } },
  set: (k: 'cam' | 'mic' | 'out', v: string) => { try { localStorage.setItem('spr-dev-' + k, v) } catch { /* private mode */ } },
}

export function Video({ stream, mirror, fit, onReady }: { stream: MediaStream | null; mirror?: boolean; fit?: boolean; onReady?: () => void }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => { const v = ref.current; if (v && v.srcObject !== stream) { v.srcObject = stream; v.play?.().catch(() => {}) } }, [stream])
  return <video ref={ref} autoPlay playsInline muted onLoadedData={onReady} style={{ transform: mirror ? 'scaleX(-1)' : undefined, objectFit: fit ? 'contain' : 'cover' }} />
}

export function RemoteAudio({ stream, out }: { stream: MediaStream | null; out: string }) {
  const ref = useRef<HTMLAudioElement>(null)
  useEffect(() => {
    const a = ref.current; if (!a) return
    // Only the sound goes in here. With the picture in the same player, the voice follows the video clock and can stop with it
    const ids = (m: MediaStream | null) => (m ? m.getAudioTracks().map(t => t.id).join() : ''), old = a.srcObject as MediaStream | null
    if (ids(old) !== ids(stream)) a.srcObject = stream && stream.getAudioTracks().length ? new MediaStream(stream.getAudioTracks()) : null
    const go = () => a.play().catch(() => {})
    go(); const t = setInterval(() => { if (a.paused && stream?.getAudioTracks().length) go() }, 1500)
    window.addEventListener('pointerdown', go)
    return () => { clearInterval(t); window.removeEventListener('pointerdown', go) }
  }, [stream])
  useEffect(() => { (ref.current as any)?.setSinkId?.(out).catch(() => {}) }, [out])
  return <audio ref={ref} autoPlay />
}

export type TileData = {
  key: string; id?: number; name: string; label: string; color: string; stream: MediaStream | null; local?: boolean
  on: boolean            // this person is sending a picture (camera or screen)
  screen: boolean; muted: boolean; note?: string; wait?: string
}

export function Tile({ t, size, cls, onPin, pinned, out, onFull, full }: { t: TileData; size: number; cls: string; onPin?: () => void; pinned?: boolean; out: string; onFull?: () => void; full?: boolean }) {
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(false), [t.stream, t.on])
  const show = t.on && ready, note = t.wait || (t.on ? (ready ? '' : t.local ? 'Starting camera…' : 'Connecting video…') : t.note)
  return <div className={'tile ' + cls + (show ? ' has-video' : '')} data-key={t.key} data-name={t.label} onDoubleClick={onFull}>
    {t.on && t.stream && <Video stream={t.stream} mirror={t.local && !t.screen} fit={t.screen} onReady={() => setReady(true)} />}
    {!show && <div className="noprev"><span className="ring-ava"><Ava p={{ id: t.id, name: t.name, pastel_color: t.color }} size={size} /></span>{note && <p>{note}</p>}</div>}
    {show && t.wait && <span className="tstate">{t.wait}</span>}
    {!t.local && t.stream && <RemoteAudio stream={t.stream} out={out} />}
    <span className="tname">{t.muted && <Icon n="micoff" size={13} />}{t.label}{t.screen && ', sharing'}</span>
    {onFull && show && <button className="tfull" onClick={onFull} onDoubleClick={e => e.stopPropagation()} title={full ? 'Exit full screen (Esc)' : 'Show the shared screen on your whole display'}><Icon n={full ? 'x' : 'expand'} size={17} />{full ? 'Exit full screen' : 'Full screen'}</button>}
    {onPin && <button className="tpin" onClick={onPin} aria-label={pinned ? `Stop showing ${t.label} larger` : `Show ${t.label} larger`} title={pinned ? 'Back to everyone' : 'Show larger'}><Icon n={pinned ? 'grid' : 'expand'} size={16} /></button>}
  </div>
}

export function Dialog({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const old = document.activeElement as HTMLElement | null; ref.current?.focus()
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', h, true); return () => { window.removeEventListener('keydown', h, true); old?.focus?.() }
  }, [])
  return <div className="rdlg-bg" onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <div ref={ref} tabIndex={-1} className={'rdlg' + (wide ? ' wide' : '')} role="dialog" aria-modal="true" aria-label={title}>
      <header><h2>{title}</h2><button className="icon-btn" aria-label="Close" onClick={onClose}><Icon n="x" size={18} /></button></header>{children}</div></div>
}

export type Source = { id: string; name: string; screen: boolean; thumb: string }
export function ShareDialog({ load, onShare, onClose }: { load: () => Promise<Source[]>; onShare: (s: Source, audio: boolean) => Promise<string>; onClose: () => void }) {
  const [list, setList] = useState<Source[] | null>(null), [tab, setTab] = useState<'screen' | 'window'>('screen'), [id, setId] = useState(''), [audio, setAudio] = useState(false), [msg, setMsg] = useState(''), [busy, setBusy] = useState(false)
  const refresh = () => load().then(l => { setList(l); setId(i => l.some(x => x.id === i) ? i : l.find(x => x.screen)?.id || '') }).catch(() => { setList([]); setMsg('The list of screens could not be loaded. Close this and try again.') })
  useEffect(() => { refresh() }, [])
  const shown = (list || []).filter(x => x.screen === (tab === 'screen')), sel = list?.find(x => x.id === id)
  const go = async (s = sel) => { if (!s || busy) return; setBusy(true); setMsg(''); const e = await onShare(s, audio); setBusy(false); if (e) { setMsg(e); refresh() } }
  return <Dialog title="Share your screen" wide onClose={onClose}>
    <div className="rtabs" role="tablist">
      {(['screen', 'window'] as const).map(k => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}><Icon n={k === 'screen' ? 'screen' : 'window'} size={16} /> {k === 'screen' ? 'Entire screen' : 'One window'}</button>)}</div>
    <div className="srcs">
      {!list && <p className="muted">Finding your screens…</p>}
      {list && !shown.length && <p className="muted">{tab === 'window' ? 'No open windows were found. A minimised window must be opened first.' : 'No screens were found.'}</p>}
      {shown.map(x => <button key={x.id} className="src" aria-pressed={id === x.id} onClick={() => setId(x.id)} onDoubleClick={() => go(x)}>
        <span className="thumb">{x.thumb ? <img src={x.thumb} alt="" /> : <Icon n={x.screen ? 'screen' : 'window'} size={30} />}</span><b title={x.name}>{x.name}</b></button>)}
    </div>
    {tab === 'window' && !!shown.length && <p className="muted">Keep the window open while you share it. Others see a frozen picture if you minimise it.</p>}
    {msg && <p className="rwarn" role="alert">{msg}</p>}
    <footer><label className="rswitch"><input type="checkbox" role="switch" checked={audio} onChange={e => setAudio(e.target.checked)} /><i /><span>Include computer sound<small>Use headphones so others do not hear themselves</small></span></label>
      <div className="acts"><button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={!sel || busy || !shown.some(x => x.id === id)} onClick={() => go()}>{busy ? 'Starting…' : 'Share'}</button></div></footer>
  </Dialog>
}

export function DeviceDialog({ onPick, onClose, out }: { onPick: (k: 'cam' | 'mic' | 'out', id: string) => void; onClose: () => void; out: boolean }) {
  const [devs, setDevs] = useState<MediaDeviceInfo[]>([]), [, bump] = useState(0)
  useEffect(() => {
    const f = () => navigator.mediaDevices?.enumerateDevices().then(setDevs).catch(() => {}); f()
    navigator.mediaDevices?.addEventListener?.('devicechange', f); return () => navigator.mediaDevices?.removeEventListener?.('devicechange', f)
  }, [])
  const row = (k: 'cam' | 'mic' | 'out', kind: string, label: string, none: string) => {
    const l = devs.filter(d => d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
    return <label className="rfield">{label}<select value={l.some(d => d.deviceId === prefs.get(k)) ? prefs.get(k) : ''} disabled={!l.length} onChange={e => { prefs.set(k, e.target.value); onPick(k, e.target.value); bump(n => n + 1) }}>
      <option value="">{l.length ? 'Computer default' : none}</option>{l.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `${label} ${i + 1}`}</option>)}</select></label>
  }
  return <Dialog title="Devices" onClose={onClose}>
    {row('cam', 'videoinput', 'Camera', 'No camera found')}{row('mic', 'audioinput', 'Microphone', 'No microphone found')}{out && row('out', 'audiooutput', 'Speaker', 'No speaker found')}
    <footer><span /><div className="acts"><button className="btn" onClick={onClose}>Done</button></div></footer></Dialog>
}
