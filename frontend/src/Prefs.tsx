import { useState } from 'react'
import { api } from './api'
import { Icon } from './icons'
import { RINGTONES, getRingtone, msgSoundOn, previewRing } from './ring'

export const STATUSES: { k: string; label: string; color: string; hint: string }[] = [
  { k: 'available', label: 'Available', color: '#2e9e5b', hint: 'Calls and messages alert you' },
  { k: 'busy', label: 'Busy', color: '#c4314b', hint: 'Shown as busy; alerts still arrive' },
  { k: 'dnd', label: 'Do not disturb', color: '#a4262c', hint: 'No rings, no popups, no sounds' },
  { k: 'away', label: 'Away', color: '#e8a400', hint: 'Shown as away; alerts still arrive' },
]
export const statusColor = (k?: string) => STATUSES.find(s => s.k === k)?.color || '#2e9e5b'
const DUR: [string, number | null][] = [['Until I change it', null], ['1 hour', 60], ['Until tomorrow', 60 * 14], ['This week', 60 * 24 * 5]]

export const pushPrefs = () => (window as any).sprDesktop?.prefs?.({ ringtone: getRingtone(), msgSound: msgSoundOn() })

export default function Prefs({ status, onStatus, onClose }: { status: string; onStatus: (s: string) => void; onClose: () => void }) {
  const [st, setSt] = useState(status), [dur, setDur] = useState(0), [tone, setTone] = useState(getRingtone()), [snd, setSnd] = useState(msgSoundOn())
  const pick = (k: string) => { setSt(k); api.put('/me/status', { status: k, minutes: k === 'available' ? null : DUR[dur][1] }).then(() => onStatus(k)).catch(() => {}) }
  const pickTone = (k: string) => { setTone(k); localStorage.setItem('spr_ringtone', k); pushPrefs(); previewRing() }
  const flipSnd = () => { const v = !snd; setSnd(v); localStorage.setItem('spr_msgsound', v ? '1' : '0'); pushPrefs() }
  return <div className="modal-bg" onClick={onClose}><div className="modal prefs" onClick={e => e.stopPropagation()}>
    <div className="row" style={{ justifyContent: 'space-between' }}><h3 style={{ margin: 0 }}>Status and sounds</h3><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon n="x" /></button></div>
    <h4>Status</h4>
    {STATUSES.map(s => <button key={s.k} className={'pf-row' + (st === s.k ? ' on' : '')} onClick={() => pick(s.k)}>
      <i className="pf-dot" style={{ background: s.color }} /><span><b>{s.label}</b><small>{s.hint}</small></span>{st === s.k && <Icon n="check" size={16} />}</button>)}
    {st !== 'available' && <label className="pf-dur">Reset to Available <select value={dur} onChange={e => { setDur(+e.target.value); api.put('/me/status', { status: st, minutes: DUR[+e.target.value][1] }).catch(() => {}) }}>{DUR.map((d, i) => <option key={i} value={i}>{d[0]}</option>)}</select></label>}
    <h4>Call ringtone</h4>
    <div className="pf-tones">{Object.entries(RINGTONES).map(([k, v]) => <button key={k} className={'pf-tone' + (tone === k ? ' on' : '')} onClick={() => pickTone(k)}>{v.label}</button>)}</div>
    <label className="pf-sw"><input type="checkbox" checked={snd} onChange={flipSnd} /> Play a sound for new messages</label>
    <small className="mute">Per-chat alerts: open a chat and use the bell in its header to mute it or get alerts for @mentions only.</small>
  </div></div>
}
