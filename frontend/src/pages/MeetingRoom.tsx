// The call and meeting screen. A call (meeting.instant) behaves like a phone call; a scheduled meeting has a lobby and stays open.
import { PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { api, auth, fmtClock, fmtDur, Meeting, User } from '../api'
import { Icon } from '../icons'
import { Ava, STATUS_TEXT, toast } from '../ui'
import { startRing, stopRing } from '../ring'
import { recorderView } from '../room/record'
import { DeviceDialog, prefs, ShareDialog, Source, Tile, TileData } from '../room/parts'

type Part = { id: number; sid: string; joined_at: string; name: string; pastel_color: string; title?: string | null; state?: string | null }
type Sig = { id: number; from_user: number; sid: string; kind: 'offer' | 'answer' | 'ice' | 'restart'; payload: string }
type RMsg = { id: number; body: string; created_at: string; user_id: number; name: string }
type Peer = {
  pc: RTCPeerConnection; uid: number; sid: string; g?: string; stream: MediaStream; queue: RTCIceCandidateInit[]; ready: boolean
  vSender: RTCRtpSender | null; aSender: RTCRtpSender | null; born: number; lostAt: number; frames: number; framesAt: number; stalled: boolean; jb: number; je: number; late: number
}
type PollRes = { sid: string; participants: Part[]; signals: Sig[]; messages: RMsg[]; recording_by: number | null; recording_name: string | null; cancelled: boolean; declined?: number[]; lost?: number[]; lines?: Record<string, string> }
type CamFail = '' | 'busy' | 'blocked' | 'none' | 'stopped' | 'failed'

const secure = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
const desk = () => (window as any).sprDesktop
const canShare = () => !!navigator.mediaDevices?.getDisplayMedia
const camWhy: Record<Exclude<CamFail, ''>, string> = {
  busy: 'Your camera is being used by another app. Close that app and the camera will start here.',
  blocked: 'Your camera is blocked. Allow camera access for this app in your browser or Windows privacy settings.',
  none: 'No camera was found. Connect one, then try again.',
  stopped: 'Your camera stopped sending a picture. Trying again…',
  failed: 'Your camera could not start.',
}
const whyOf = (e: any): CamFail => ['NotReadableError', 'AbortError', 'TrackStartError'].includes(e?.name) ? 'busy' : ['NotAllowedError', 'SecurityError'].includes(e?.name) ? 'blocked' : ['NotFoundError', 'OverconstrainedError'].includes(e?.name) ? 'none' : 'failed'
// State other people's screens rely on, for example "m1,c1,s0": microphone, camera (2 = failed to start), screen
const readState = (s?: string | null) => { const m = /m(\d),c(\d),s(\d)/.exec(s || ''); return m ? { mic: m[1] === '1', cam: +m[2], screen: m[3] === '1' } : null }
const audioWant = () => ({ echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(prefs.get('mic') ? { deviceId: { ideal: prefs.get('mic') } } : {}) })
const videoWant = () => ({ width: { ideal: 1280 }, height: { ideal: 720 }, ...(prefs.get('cam') ? { deviceId: { ideal: prefs.get('cam') } } : {}) })

// Lives in the shell, not in a route, so moving to another section keeps the call, the sound and a shared screen going.
// `mini` is the small floating window shown while the person is somewhere else in the app.
export default function MeetingRoom({ me, id: mid, search, mini, onEnd }: { me: User; id: number; search: string; mini: boolean; onEnd: () => void }) {
  const nav = useNavigate(), qs = useRef(new URLSearchParams(search)).current
  const audioOnly = qs.get('audio') === '1', isCall = qs.get('call') === '1', callTo = qs.get('to') || ''
  const [meeting, setMeeting] = useState<Meeting | null>(null), [phase, setPhase] = useState<'lobby' | 'in'>('lobby'), [err, setErr] = useState('')
  const [micOn, setMicOn] = useState(true), [camOn, setCamOn] = useState(!audioOnly), [camFail, setCamFail] = useState<CamFail>(''), [camBusy, setCamBusy] = useState(false), [micFail, setMicFail] = useState(false)
  const [sharing, setSharing] = useState(''), [media, setMedia] = useState<'idle' | 'ok' | 'none'>('idle'), [hideWarn, setHideWarn] = useState(false)
  const [localView, setLocalView] = useState<MediaStream | null>(null), [, bump] = useState(0), [parts, setParts] = useState<Part[]>([]), [lost, setLost] = useState<number[]>([]), [offline, setOffline] = useState(false)
  const [side, setSide] = useState<'' | 'chat' | 'people'>(''), [msgs, setMsgs] = useState<RMsg[]>([]), [text, setText] = useState(''), [unread, setUnread] = useState(0)
  const [recBy, setRecBy] = useState<number | null>(null), [recName, setRecName] = useState<string | null>(null), [recording, setRecording] = useState(false), [saving, setSaving] = useState(false)
  const [secs, setSecs] = useState(0), [answered, setAnswered] = useState(false), [noAnswer, setNoAnswer] = useState(false), [declined, setDeclined] = useState(false)
  const [dlg, setDlg] = useState<'' | 'share' | 'devices'>(''), [more, setMore] = useState(false), [pin, setPin] = useState(''), [out, setOut] = useState(prefs.get('out')), [full, setFull] = useState(false)
  const [adding, setAdding] = useState(false), [q, setQ] = useState(''), [found, setFound] = useState<User[]>([]), [picked, setPicked] = useState<number[]>([])
  const isCallRoom = isCall || !!meeting?.instant, hadOthers = useRef(false), alone = useRef(0), told = useRef(new Set<number>())

  const mic = useRef<MediaStreamTrack | null>(null), cam = useRef<MediaStreamTrack | null>(null), screen = useRef<MediaStreamTrack | null>(null)
  const mixed = useRef<{ ctx: AudioContext; dest: MediaStreamAudioDestinationNode; mic: MediaStreamAudioSourceNode | null; track: MediaStreamTrack; shared: MediaStreamTrack } | null>(null)
  const peers = useRef(new Map<string, Peer>()), cursor = useRef({ sig: 0, msg: 0 }), ice = useRef<RTCIceServer[]>([]), tries = useRef(new Map<string, { n: number; next: number }>()), missing = useRef(new Map<string, number>())
  const alive = useRef(false), gone = useRef(false), leaving = useRef(false), startedAt = useRef(0), list = useRef<Part[]>([]), roomEl = useRef<HTMLDivElement>(null)
  const recRef = useRef<{ stop: () => Promise<void>; hook: (k: string, s: MediaStream) => void; mic: (t: MediaStreamTrack | null) => void } | null>(null)
  const [lines, setLines] = useState<Record<string, string>>({}), [cine, setCine] = useState(false), [quiet, setQuiet] = useState(false)
  const talk = useRef(new Set<string>()), scene = useRef<{ title: string; tiles: TileData[] }>({ title: '', tiles: [] })
  const tick = () => bump(n => n + 1)
  // Values the polling loop reads; it outlives any single render
  const view = { side: mini ? '' : side, mini, meeting, isCallRoom, micOn, camOn, camFail, sharing: !!sharing }, now = useRef(view); now.current = view

  // ---------- my microphone, camera and screen
  const live = (t: MediaStreamTrack | null) => t && t.readyState === 'live' ? t : null
  const videoOut = () => live(screen.current) || live(cam.current), audioOut = () => mixed.current?.track || live(mic.current)
  // A shared screen must stay readable: full size and more data, fewer pictures a second if the line is slow
  const sharp = (s: RTCRtpSender) => { const p = s.getParameters() as any, on = !!live(screen.current); if (!p.encodings?.length) return; p.degradationPreference = on ? 'maintain-resolution' : 'balanced'; if (on) p.encodings[0].maxBitrate = 5_000_000; else delete p.encodings[0].maxBitrate; s.setParameters(p).catch(() => {}) }
  const pushVideo = () => { const t = videoOut(); peers.current.forEach(p => p.vSender?.replaceTrack(t).then(() => sharp(p.vSender!)).catch(() => {})); setLocalView(t ? new MediaStream([t]) : null) }
  const pushAudio = () => { const t = audioOut(); peers.current.forEach(p => p.aSender?.replaceTrack(t).catch(() => {})); recRef.current?.mic(live(mic.current)) }
  const camHad = useRef(false), camResets = useRef(0)
  const useCam = (t: MediaStreamTrack) => {
    if (cam.current !== t) cam.current?.stop()
    cam.current = t; camHad.current = true; camResets.current = 0; setCamFail(''); setHideWarn(false)
    const bad = () => { if (cam.current === t) { t.stop(); cam.current = null; setCamFail('stopped'); pushVideo(); setTimeout(() => { if (!gone.current && now.current.camOn && !cam.current) openCam() }, 600) } }
    t.onended = bad
    t.onmute = () => setTimeout(() => { if (t.muted && t.readyState === 'live') bad() }, 4000)
    if (t.muted) t.onmute(new Event('mute'))
    pushVideo()
  }
  const useMic = (t: MediaStreamTrack) => {
    if (mic.current !== t) mic.current?.stop()
    mic.current = t; t.enabled = now.current.micOn; setMicFail(false)
    t.onended = () => { if (mic.current === t) { mic.current = null; setMicFail(true); pushAudio() } }
    const m = mixed.current; if (m) { m.mic?.disconnect(); m.mic = m.ctx.createMediaStreamSource(new MediaStream([t])); m.mic.connect(m.dest) }
    pushAudio()
  }
  const camLock = useRef(false)
  const openCam = async () => {
    if (camLock.current) return
    camLock.current = true; setCamBusy(true)
    for (let n = 0; ; n++) {
      try {
        const t = (await navigator.mediaDevices.getUserMedia({ video: videoWant() })).getVideoTracks()[0]
        if (gone.current || !now.current.camOn) t.stop(); else useCam(t)
        break
      } catch (e) {
        if (gone.current) break
        const why = whyOf(e)
        // After a crash of the desktop app's camera service no camera is listed until that service is restarted
        if (why === 'none' && n < 2 && camResets.current < 5 && desk()?.camReset) {
          camResets.current++; await desk().camReset().catch(() => {}); await new Promise(r => setTimeout(r, 900))
          if (gone.current || !now.current.camOn) break
          continue
        }
        setCamFail(why === 'none' && camHad.current ? 'stopped' : why)   // it worked a moment ago, so keep trying
        break
      }
    }
    camLock.current = false; setCamBusy(false)
  }
  const openMic = async () => {
    try { const t = (await navigator.mediaDevices.getUserMedia({ audio: audioWant() })).getAudioTracks()[0]; if (gone.current) { t.stop(); return false } useMic(t); return true }
    catch { setMicFail(true); return false }
  }
  const getMedia = useCallback(async () => {
    if (!secure) { setMedia('none'); setMicOn(false); setCamOn(false); return }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: audioWant(), video: audioOnly ? false : videoWant() })
      if (gone.current) { s.getTracks().forEach(t => t.stop()); return }
      useMic(s.getAudioTracks()[0]); if (s.getVideoTracks()[0]) useCam(s.getVideoTracks()[0])
      setMedia('ok')
    } catch {   // ask for each on its own, so one missing device never takes the other down and we can say which one failed
      const ok = await openMic(); if (!audioOnly) await openCam()
      if (!ok) setMicOn(false)
      setMedia(ok || cam.current ? 'ok' : 'none')
    }
  }, [])
  const stopAll = () => { cam.current?.stop(); mic.current?.stop(); screen.current?.stop(); mixed.current?.shared.stop(); mixed.current?.ctx.close().catch(() => {}); mixed.current = null }

  useEffect(() => {
    gone.current = false
    api.get<{ meeting: Meeting }>(`/meetings/${mid}`).then(r => setMeeting(r.meeting)).catch(e => setErr(e.message))
    getMedia()
    return () => { gone.current = true; stopAll() }
  }, [mid, getMedia])
  useEffect(() => {
    if (mini) { setDlg(''); setMore(false); setAdding(false); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); return }
    if (side === 'chat') setUnread(0)
    document.body.classList.add('in-room'); return () => document.body.classList.remove('in-room')
  }, [mini])
  // Walking away from a lobby or an error closes it. Only a call that is running or ringing stays open.
  useEffect(() => { if (mini && (err || (phase === 'lobby' && qs.get('join') !== '1'))) { if (err) toast(err); onEnd() } }, [mini, err, phase])
  useEffect(() => { if (mic.current) mic.current.enabled = micOn }, [micOn])
  // Keep trying while another app holds the camera, and pick it up as soon as it is free
  useEffect(() => { if (!camOn || (camFail !== 'busy' && camFail !== 'stopped')) return; const t = setInterval(openCam, 7000); return () => clearInterval(t) }, [camOn, camFail])

  // ---------- connections to the other people
  const chain = useRef<Promise<any>>(Promise.resolve())
  const send = (to: number, kind: Sig['kind'], body: any) => {   // one at a time, so candidates never overtake their offer
    const go = () => api.post(`/meetings/${mid}/signal`, { to, kind, payload: JSON.stringify(body) })
    chain.current = chain.current.then(() => go().catch(() => new Promise(r => setTimeout(r, 400)).then(go))).catch(() => {})
  }
  const drop = (key: string) => { const p = peers.current.get(key); if (!p) return; p.pc.onconnectionstatechange = null; p.pc.onicecandidate = null; try { p.pc.close() } catch { /* closed */ } peers.current.delete(key); tick() }
  const makePeer = (uid: number, sid: string, g?: string): Peer => {
    const key = `${uid}:${sid}`; drop(key)
    const pc = new RTCPeerConnection({ iceServers: ice.current }), t0 = Date.now()
    const peer: Peer = { pc, uid, sid, g, stream: new MediaStream(), queue: [], ready: false, vSender: null, aSender: null, born: t0, lostAt: 0, frames: 0, framesAt: t0, stalled: false, jb: 0, je: 0, late: 0 }
    pc.onicecandidate = e => { if (e.candidate) send(uid, 'ice', { ...e.candidate.toJSON(), g: peer.g }) }
    pc.ontrack = e => { peer.stream = new MediaStream(pc.getReceivers().map(r => r.track).filter(Boolean)); e.track.onmute = e.track.onunmute = tick; tick() }
    pc.onconnectionstatechange = () => { const s = pc.connectionState; if (s === 'connected') { peer.lostAt = 0; peer.framesAt = Date.now() } else if (!peer.lostAt && (s === 'disconnected' || s === 'failed' || s === 'closed')) peer.lostAt = Date.now(); tick() }
    peers.current.set(key, peer)
    return peer
  }
  const attachLocal = (peer: Peer) => Promise.all(peer.pc.getTransceivers().map(async t => {
    const k = t.receiver.track.kind, tr = k === 'audio' ? audioOut() : videoOut()
    try { t.direction = 'sendrecv' } catch { /* stopped */ }
    if (k === 'audio') peer.aSender = t.sender; else peer.vSender = t.sender
    if (tr) await t.sender.replaceTrack(tr).catch(() => {})
  }))
  const flush = async (p: Peer) => { p.ready = true; for (const c of p.queue.splice(0)) await p.pc.addIceCandidate(c).catch(() => {}) }
  const offer = async (uid: number, sid: string) => {
    const p = makePeer(uid, sid, Math.random().toString(36).slice(2, 10))
    try {
      p.pc.addTransceiver('audio', { direction: 'sendrecv' }); p.pc.addTransceiver('video', { direction: 'sendrecv' }); await attachLocal(p)
      await p.pc.setLocalDescription(await p.pc.createOffer())
      send(uid, 'offer', { type: 'offer', sdp: p.pc.localDescription!.sdp, g: p.g })
    } catch { drop(`${uid}:${sid}`) }
  }
  // The later joiner offers. The answerer must reuse the transceivers that came with the offer, or it would send nothing.
  const iOffer = (p: Part) => { const m = list.current.find(x => x.id === me.id); return !!m && (p.joined_at < m.joined_at || (p.joined_at === m.joined_at && p.id < me.id)) }

  const onSignal = async (s: Sig) => {
    const key = `${s.from_user}:${s.sid}`
    try {
      const d = JSON.parse(s.payload || '{}')
      if (s.kind === 'offer') {
        const p = makePeer(s.from_user, s.sid, d.g)
        await p.pc.setRemoteDescription({ type: 'offer', sdp: d.sdp }); await attachLocal(p); await flush(p)
        await p.pc.setLocalDescription(await p.pc.createAnswer())
        send(s.from_user, 'answer', { type: 'answer', sdp: p.pc.localDescription!.sdp, g: p.g })
        return
      }
      if (s.kind === 'restart') { const who = list.current.find(p => p.id === s.from_user && p.sid === s.sid); if (who && iOffer(who)) await offer(who.id, who.sid); return }
      const p = peers.current.get(key); if (!p || (d.g && p.g && d.g !== p.g)) return   // left over from an earlier attempt
      if (s.kind === 'answer') { if (p.pc.signalingState === 'have-local-offer') { await p.pc.setRemoteDescription({ type: 'answer', sdp: d.sdp }); await flush(p) } }
      else if (p.ready) await p.pc.addIceCandidate(d).catch(() => {}); else p.queue.push(d)
    } catch { /* a bad signal must not stop the call */ }
  }

  // Looks at every connection after each poll and rebuilds the ones that are stuck
  const heal = async () => {
    const t = Date.now(), others = list.current.filter(p => p.id !== me.id), keys = new Set(others.map(p => `${p.id}:${p.sid}`))
    for (const k of [...peers.current.keys()]) if (!keys.has(k)) drop(k)
    for (const k of [...missing.current.keys()]) if (!keys.has(k)) missing.current.delete(k)
    for (const p of others) {
      const key = `${p.id}:${p.sid}`, pr = peers.current.get(key), mineToOffer = iOffer(p), st = readState(p.state)
      let bad = false, still = false
      if (!pr) {
        if (mineToOffer) { await offer(p.id, p.sid); continue }
        if (!missing.current.has(key)) missing.current.set(key, t)
        bad = t - missing.current.get(key)! > 6000
      } else {
        missing.current.delete(key)
        const s = pr.pc.connectionState
        if (s === 'connected') {
          let n = 0; try { (await pr.pc.getStats()).forEach((r: any) => {
            if (r.type !== 'inbound-rtp') return
            if (r.kind === 'video') { n += r.framesDecoded || 0; return }
            const jb = r.jitterBufferDelay || 0, je = r.jitterBufferEmittedCount || 0, wait = je > pr.je ? (jb - pr.jb) / (je - pr.je) : 0   // seconds the voice is held back
            pr.jb = jb; pr.je = je
            if (wait < 0.8) pr.late = 0; else if (!pr.late) pr.late = t
          }) } catch { /* closing */ }
          const sends = !!st && (st.cam === 1 || st.screen)
          if (n !== pr.frames || !sends || document.hidden) { if (pr.stalled) tick(); pr.frames = n; pr.framesAt = t; pr.stalled = false }
          else if (t - pr.framesAt > 5000 && !(st!.screen && n > 0)) { if (!pr.stalled) { pr.stalled = true; tick() } }   // a still screen sends few frames, and that is fine
          still = pr.stalled && t - pr.framesAt > 8000
          bad = still || (pr.late > 0 && t - pr.late > 4000 && t - pr.born > 20000)   // a long hiccup can leave the voice seconds behind: start afresh
          if (!bad && t - pr.born > 20000) tries.current.delete(`${p.id}`)
        } else bad = s === 'failed' || s === 'closed' || (s === 'disconnected' ? t - pr.lostAt > 5000 : t - pr.born > 12000)
      }
      if (!bad) continue
      const a = tries.current.get(`${p.id}`) || { n: 0, next: 0 }
      if (t < a.next || (still && a.n >= 3)) continue
      tries.current.set(`${p.id}`, { n: a.n + 1, next: t + Math.min(8000 + a.n * 6000, 30000) })
      if (mineToOffer) await offer(p.id, p.sid); else send(p.id, 'restart', {})
    }
    if (recRef.current) peers.current.forEach((p, k) => recRef.current!.hook(k, p.stream))
  }

  // ---------- join, poll, leave
  const busy = useRef(0), again = useRef(false), fails = useRef(0), loop = useRef<number>()
  const poll = async () => {
    const n = now.current, st = `m${n.micOn && mic.current ? 1 : 0},c${!n.camOn ? 0 : cam.current ? 1 : n.camFail ? 2 : 0},s${n.sharing ? 1 : 0}`
    let r: PollRes
    try {
      r = await Promise.race([api.get<PollRes>(`/meetings/${mid}/poll?sig=${cursor.current.sig}&msg=${cursor.current.msg}&st=${st}`), new Promise<never>((_, no) => setTimeout(() => no(new Error('timeout')), 9000))])
    } catch (e: any) {
      if (!alive.current) return
      if (/Join the meeting first/i.test(e.message)) {   // we dropped off for a while: come back in
        peers.current.forEach((_, k) => drop(k))
        try { await doJoin() } catch (x: any) { if (/ended/i.test(x.message)) { toast('Call ended'); await leave() } }
      } else if (++fails.current >= 2) setOffline(true)
      return
    }
    if (!alive.current) return
    fails.current = 0; setOffline(false)
    if (r.cancelled) { toast(n.isCallRoom ? 'Call ended' : 'This meeting was cancelled'); await leave(); return }
    list.current = r.participants; setParts(r.participants); setLost(r.lost || []); setLines(l => JSON.stringify(l) === JSON.stringify(r.lines || {}) ? l : r.lines || {}); setRecBy(r.recording_by); setRecName(r.recording_name)
    for (const s of r.signals) { cursor.current.sig = Math.max(cursor.current.sig, s.id); await onSignal(s) }
    if (r.messages.length) {
      cursor.current.msg = Math.max(cursor.current.msg, ...r.messages.map(m => m.id))
      setMsgs(old => { const mp = new Map(old.map(x => [x.id, x])); r.messages.forEach(x => mp.set(x.id, x)); return [...mp.values()].sort((a, b) => a.id - b.id) })
      if (n.side !== 'chat') setUnread(c => c + r.messages.filter(m => m.user_id !== me.id).length)
    }
    await heal()
    if (!now.current.isCallRoom) return
    // Someone pressed Decline: say so, and stop ringing once nobody is left to answer
    const no = (r.declined || []).filter(i => i !== me.id && !r.participants.some(p => p.id === i)), ppl = (now.current.meeting?.attendees || []).filter(a => a.id !== me.id)
    no.filter(i => !told.current.has(i)).forEach(i => { told.current.add(i); const nm = ppl.find(a => a.id === i)?.name; if (nm && (hadOthers.current || ppl.length > 1)) toast(`${nm} declined the call`) })
    if (no.length && !hadOthers.current && r.participants.length < 2 && ppl.length > 0 && ppl.every(a => no.includes(a.id))) { setDeclined(true); setNoAnswer(true) }
    // A call ends when one person is left. Someone whose connection dropped gets a moment to come back first.
    if (r.participants.length > 1) { hadOthers.current = true; alone.current = 0 }
    else if (hadOthers.current && !(r.lost || []).some(i => i !== me.id) && ++alone.current >= 2) { toast('Call ended'); await leave() }
  }
  const pollRef = useRef(poll); pollRef.current = poll
  const run = async () => {   // never two polls at once; a change of state asks for one straight away
    clearTimeout(loop.current)
    if (!alive.current) return
    if (busy.current) { again.current = true; return }
    busy.current = 1; await pollRef.current().catch(() => {}); busy.current = 0
    if (!alive.current) return
    const soon = again.current; again.current = false
    const forming = list.current.some(p => p.id !== me.id && peers.current.get(`${p.id}:${p.sid}`)?.pc.connectionState !== 'connected')
    loop.current = window.setTimeout(run, soon ? 0 : forming ? 700 : 1500)
  }
  useEffect(() => { if (alive.current) run() }, [micOn, camOn, camFail, sharing, localView])

  const doJoin = async () => {
    const r = await api.post<{ sid: string; ice: RTCIceServer[]; signal_after: number; msg_after: number }>(`/meetings/${mid}/join`)
    ice.current = r.ice || []; cursor.current = { sig: r.signal_after, msg: Math.max(cursor.current.msg, r.msg_after) }
  }
  const join = async () => {
    try { await doJoin() } catch (e: any) { setErr(e.message); return }
    if (gone.current || leaving.current) { api.post(`/meetings/${mid}/leave`).catch(() => {}); return }
    alive.current = true; startedAt.current = Date.now(); setPhase('in'); run()
  }
  const autoJoin = useRef(qs.get('join') === '1')
  useEffect(() => { if (autoJoin.current && phase === 'lobby' && media !== 'idle' && meeting) { autoJoin.current = false; join() } }, [media, meeting, phase])

  const leave = async () => {
    if (leaving.current) return
    leaving.current = true; alive.current = false; clearTimeout(loop.current); stopRing()
    if (recRef.current) { setSaving(true); await recRef.current.stop().catch(() => {}); setSaving(false) }
    peers.current.forEach((_, k) => drop(k)); stopAll()
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    await api.post(`/meetings/${mid}/leave`).catch(() => {})
    const n = now.current; if (!n.mini) nav(n.meeting?.chat_id ? '/chat/' + n.meeting.chat_id : n.isCallRoom ? '/calls' : '/calendar', { replace: true })
    onEnd()
  }
  useEffect(() => {
    const bye = () => { if (alive.current) fetch(`/api/meetings/${mid}/leave`, { method: 'POST', keepalive: true, headers: { Authorization: 'Bearer ' + auth.token() } }).catch(() => {}) }
    window.addEventListener('pagehide', bye)
    return () => { window.removeEventListener('pagehide', bye); recRef.current?.stop().catch(() => {}); if (alive.current) { bye(); alive.current = false; clearTimeout(loop.current); peers.current.forEach((_, k) => drop(k)) } }
  }, [mid])

  // ---------- controls
  const toggleCam = () => {
    if (sharing) return toast('Your screen is being shared. Stop sharing to use the camera.')
    if (!secure) return toast('The camera needs a secure (HTTPS) connection')
    if (camOn && camFail && camFail !== 'stopped') { now.current.camOn = true; openCam(); return }   // pressed again after a failure: try again
    if (camOn) { setCamOn(false); now.current.camOn = false; const t = cam.current; cam.current = null; t?.stop(); setCamFail(''); pushVideo() }
    else { setCamOn(true); now.current.camOn = true; setHideWarn(false); openCam() }
  }
  const toggleMic = async () => {
    if (live(mic.current)) return setMicOn(v => !v)
    if (!secure) return toast('The microphone needs a secure (HTTPS) connection')
    now.current.micOn = true; if (await openMic()) { setMicOn(true); setMedia('ok') }
  }
  const pickDevice = (k: 'cam' | 'mic' | 'out', v: string) => { if (k === 'out') setOut(v); else if (k === 'mic') openMic(); else if (camOn && !sharing) openCam() }

  const stopShare = () => {
    const t = screen.current; screen.current = null; if (t) { t.onended = null; t.stop() }
    const m = mixed.current; mixed.current = null; if (m) { m.shared.stop(); m.ctx.close().catch(() => {}); pushAudio() }
    setSharing(''); pushVideo()
  }
  const startShare = async (src: Source | null, audio: boolean): Promise<string> => {
    try {
      if (src) await desk().screen.pick(src.id, audio)
      const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio }), t = s.getVideoTracks()[0]
      if (gone.current || leaving.current) { s.getTracks().forEach(x => x.stop()); return '' }
      try { t.contentHint = 'detail' } catch { /* older browser */ }
      screen.current = t; t.onended = stopShare
      const sa = s.getAudioTracks()[0]
      if (sa) {   // computer sound and my microphone, mixed into the one sound the others hear
        const ctx = new AudioContext(), dest = ctx.createMediaStreamDestination(); ctx.createMediaStreamSource(new MediaStream([sa])).connect(dest)
        const mk = live(mic.current), node = mk ? ctx.createMediaStreamSource(new MediaStream([mk])) : null; node?.connect(dest)
        mixed.current = { ctx, dest, mic: node, track: dest.stream.getAudioTracks()[0], shared: sa }; pushAudio()
      }
      setSharing(src ? src.name : 'your screen'); setDlg(''); pushVideo()
      return ''
    } catch (e: any) {
      if (!src && (e?.name === 'NotAllowedError' || e?.name === 'AbortError')) return ''   // closed the browser's own window
      return src ? 'That screen or window could not be shared. It may have been closed or minimised. Choose another one.' : 'Screen sharing could not start. Try again.'
    }
  }
  const share = async () => {
    if (sharing) return stopShare()
    if (!canShare()) return toast('Screen sharing is not available on this device')
    if (desk()?.screen) return setDlg('share')
    const e = await startShare(null, true); if (e) toast(e)
  }
  const say = async () => { const body = text.trim(); if (!body) return; setText(''); api.post(`/meetings/${mid}/messages`, { body }).then(run).catch(e => { toast(e.message); setText(body) }) }
  const fullscreen = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.().catch(() => {})
  const leaveCine = () => { setCine(false); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}) }
  const toggleCine = () => { if (cine) return leaveCine(); setSide(''); setMore(false); setCine(true); if (!document.fullscreenElement) fullscreen() }
  useEffect(() => {   // the controls hide while nobody moves the mouse
    if (!cine) return
    let t = 0; const show = () => { setQuiet(false); clearTimeout(t); t = window.setTimeout(() => setQuiet(true), 2800) }, esc = (e: KeyboardEvent) => { if (e.key === 'Escape') leaveCine(); else show() }
    show(); window.addEventListener('pointermove', show); window.addEventListener('pointerdown', show); window.addEventListener('keydown', esc)
    return () => { clearTimeout(t); setQuiet(false); window.removeEventListener('pointermove', show); window.removeEventListener('pointerdown', show); window.removeEventListener('keydown', esc) }
  }, [cine])
  useEffect(() => { if (mini && cine) leaveCine() }, [mini])
  useEffect(() => { const f = () => { setFull(!!document.fullscreenElement); if (!document.fullscreenElement) setCine(false) }; document.addEventListener('fullscreenchange', f); return () => document.removeEventListener('fullscreenchange', f) }, [])

  // ---------- recording (this computer records what it shows and uploads it)
  const startRec = async () => {
    if (!window.MediaRecorder) return toast('Recording is not supported in this browser')
    try { await api.post(`/meetings/${mid}/recording`, { on: true }) } catch (e: any) { return toast(e.message) }
    const view = recorderView(), t0 = Date.now(), ac = new AudioContext(), dest = ac.createMediaStreamDestination(), hooked = new Map<string, string>(), ear = ac.createAnalyser(), wave = new Uint8Array(512)
    let heard = 0
    const hook = (k: string, s: MediaStream) => { const t = s.getAudioTracks()[0]; if (!t || hooked.get(k) === t.id) return; hooked.set(k, t.id); const src = ac.createMediaStreamSource(new MediaStream([t])); src.connect(dest); if (k === 'me') src.connect(ear) }
    const micIn = (t: MediaStreamTrack | null) => { if (t) hook('me', new MediaStream([t])) }
    micIn(live(mic.current)); peers.current.forEach((p, k) => hook(k, p.stream))
    const paint = () => {
      ear.getByteTimeDomainData(wave); if (wave.some(v => Math.abs(v - 128) > 8)) heard = Date.now()
      const talking = new Set(talk.current); if (Date.now() - heard < 700) talking.add('me')
      view.draw({ ...scene.current, talking, seconds: Math.floor((Date.now() - t0) / 1000) })
    }
    paint(); const draw = setInterval(paint, 66)
    const stream = new MediaStream([...view.cv.captureStream(15).getVideoTracks(), ...dest.stream.getAudioTracks()])
    const mime = ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find(m => MediaRecorder.isTypeSupported(m))
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 2000000 } : undefined), chunks: Blob[] = []
    rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
    const stop = () => new Promise<void>(res => {
      rec.onstop = async () => {
        clearInterval(draw); view.close(); ac.close().catch(() => {}); recRef.current = null; setRecording(false)
        const blob = new Blob(chunks, { type: rec.mimeType || 'video/webm' }), seconds = Math.round((Date.now() - t0) / 1000)
        await api.post(`/meetings/${mid}/recording`, { on: false }).catch(() => {})
        if (blob.size > 0) {
          const fd = new FormData(); fd.append('file', blob, 'recording.' + (blob.type.includes('mp4') ? 'mp4' : 'webm')); fd.append('seconds', String(seconds))
          try { const r = await fetch(`/api/meetings/${mid}/recordings`, { method: 'POST', headers: { Authorization: 'Bearer ' + auth.token() }, body: fd }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || 'Upload failed'); toast(now.current.meeting?.chat_id ? 'Recording saved to the chat' : 'Recording saved') }
          catch (e: any) { toast(e.message || 'Recording could not be saved') }
        }
        res()
      }
      if (rec.state !== 'inactive') rec.stop(); else rec.onstop!(new Event('stop'))
    })
    rec.start(5000); recRef.current = { stop, hook, mic: micIn }; setRecording(true)
  }
  const toggleRec = async () => { setMore(false); if (recording) { setSaving(true); await recRef.current?.stop(); setSaving(false) } else startRec() }

  // ---------- add people
  useEffect(() => {
    if (!adding) return
    const t = setTimeout(() => api.get<{ people: User[] }>(`/people?q=${encodeURIComponent(q)}&limit=12`).then(r => setFound(((r as any).people || r) as User[])).catch(() => {}), 200)
    return () => clearTimeout(t)
  }, [adding, q])
  const addPeople = async () => {
    if (!picked.length) return
    try { const r = await api.post<{ added: number }>(`/meetings/${mid}/invite`, { user_ids: picked }); toast(r.added ? `Calling ${r.added} ${r.added === 1 ? 'person' : 'people'}…` : 'They are already in the call'); setPicked([]); setAdding(false); setQ('') }
    catch (e: any) { toast(e.message) }
  }
  const openSide = (s: 'chat' | 'people') => { setSide(side === s ? '' : s); setAdding(false); if (s === 'chat') setUnread(0) }
  const chatEnd = useRef<HTMLDivElement>(null)
  useEffect(() => { if (side === 'chat') chatEnd.current?.scrollIntoView({ block: 'nearest' }) }, [msgs.length, side])

  // ---------- ringing the other person
  const others = parts.filter(p => p.id !== me.id), calling = isCall && !answered, quietLine = (meeting?.attendees || []).length === 2 && Object.values(lines).some(l => l === 'presenting' || l === 'dnd')
  useEffect(() => { if (isCall && others.length && !answered) { setAnswered(true); startedAt.current = Date.now() } }, [others.length])
  useEffect(() => {
    if (!calling || noAnswer || err || quietLine) { stopRing(); return }
    startRing(); const t = setTimeout(() => { stopRing(); setNoAnswer(true) }, 45000)
    return () => { clearTimeout(t); stopRing() }
  }, [calling, noAnswer, err, quietLine])
  useEffect(() => { if (!calling || !noAnswer) return; const t = setTimeout(leave, 3000); return () => clearTimeout(t) }, [calling, noAnswer])
  useEffect(() => { if (phase !== 'in') return; const t = setInterval(() => setSecs(Math.max(0, Math.floor((Date.now() - startedAt.current) / 1000))), 1000); return () => clearInterval(t) }, [phase])

  const keys = useRef<(k: string) => void>(() => {}); keys.current = k => { k === 'm' ? toggleMic() : toggleCam() }
  useEffect(() => {
    if (phase !== 'in' || mini) return
    const h = (e: KeyboardEvent) => { const k = e.key.toLowerCase(); if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || (k !== 'm' && k !== 'v') || (e.target as HTMLElement).closest?.('input,textarea,select,[contenteditable],[role=dialog]')) return; e.preventDefault(); keys.current(k) }
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h)
  }, [phase, mini])
  // Gold ring around whoever is speaking. Set on the element directly, so the page is not redrawn four times a second.
  useEffect(() => {
    if (phase !== 'in') return
    const last = new Map<string, number>()
    const t = setInterval(() => peers.current.forEach((p, k) => {
      const a = p.pc.getReceivers().find(r => r.track.kind === 'audio'), l = a?.getSynchronizationSources?.()[0]?.audioLevel || 0
      if (l > .02) last.set(k, Date.now())
      if (Date.now() - (last.get(k) || 0) < 700) talk.current.add(k); else talk.current.delete(k)
      document.querySelector(`.room [data-key="${k}"]`)?.classList.toggle('speaking', Date.now() - (last.get(k) || 0) < 700)
    }), 200)
    return () => clearInterval(t)
  }, [phase])

  // Why the person being called may not pick up: in another call, sharing their screen, or Do not disturb
  const callees = (meeting?.attendees || []).filter(a => a.id !== me.id), line = calling && callees.length === 1 ? lines[String(callees[0].id)] || '' : '', shut = line === 'presenting' || line === 'dnd'
  const first = (callTo || callees[0]?.name || 'This person').split(' ')[0]
  const lineText = line === 'incall' ? `${first} is in another call` : line === 'presenting' ? `${first} is presenting` : line === 'dnd' ? `${first} is on Do not disturb` : ''
  const lineMore = line === 'incall' ? 'They can see that you are calling.' : shut ? 'Calls do not ring for them now. They will see that you called.' : ''
  useEffect(() => { if (!shut || noAnswer) return; stopRing(); const t = setTimeout(leave, 6000); return () => clearTimeout(t) }, [shut, noAnswer])

  // ---------- what to draw
  const title = meeting?.title || callTo || (isCallRoom ? 'Call' : 'Meeting'), word = isCallRoom ? 'call' : 'meeting'
  const sendingCam = camOn && !!live(cam.current), warn = camOn && !sharing && camFail && !hideWarn ? camWhy[camFail] : micFail && !hideWarn ? 'Your microphone is not working, so the others cannot hear you.' : ''
  const mine: TileData = { key: 'me', id: me.id, name: me.name, label: 'You', color: (me as any).pastel_color, stream: localView, local: true, on: !!localView && (sendingCam || !!sharing), screen: !!sharing, muted: !micOn || micFail, note: camOn && camFail ? 'Camera not working' : camBusy ? 'Starting camera…' : '' }
  const tiles: TileData[] = [mine, ...others.map(p => {
    const pr = peers.current.get(`${p.id}:${p.sid}`), st = readState(p.state), vt = pr?.stream.getVideoTracks()[0], cs = pr?.pc.connectionState
    const waiting = cs === 'connected' ? (pr!.stalled ? 'Video is paused. Reconnecting…' : '') : cs === 'disconnected' || cs === 'failed' || (pr && tries.current.has(`${p.id}`)) ? 'Reconnecting…' : 'Connecting…'
    return { key: `${p.id}:${p.sid}`, id: p.id, name: p.name, label: p.name, color: p.pastel_color, stream: pr?.stream || null, on: !!vt && (st ? st.cam === 1 || st.screen : !vt.muted && vt.readyState === 'live'), screen: !!st?.screen, muted: !!st && !st.mic, wait: waiting, note: st?.cam === 2 ? 'Camera could not start' : 'Camera is off' }
  })]
  const n = tiles.length, presenter = tiles.find(t => t.screen && !t.local), focus = tiles.find(t => t.key === pin) || presenter, pip = n <= 2 && !focus, big = !!focus?.screen && !focus.local, theatre = cine && big && !mini
  scene.current = { title, tiles }
  useEffect(() => { if (cine && !big) leaveCine() }, [cine, big])
  const lostName = lost.filter(i => i !== me.id && !others.some(p => p.id === i)).map(i => meeting?.attendees?.find(a => a.id === i)?.name || 'The other person')[0]
  const lab = (on: boolean, a: string, b: string) => on ? a : b

  const Ctl = (p: { n: string; label: string; aria: string; onClick: () => void; cls?: string; tip?: string; disabled?: boolean; badge?: number; pressed?: boolean }) =>
    <button className={'rbtn ' + (p.cls || '')} onClick={p.onClick} aria-label={p.aria} aria-pressed={p.pressed} title={p.tip || p.aria} disabled={p.disabled}><span className="ico"><Icon n={p.n} size={21} />{!!p.badge && <em>{p.badge}</em>}</span><small>{p.label}</small></button>
  const micCtl = Ctl({ n: lab(micOn && !micFail, 'mic', 'micoff'), label: 'Mic', aria: lab(micOn && !micFail, 'Mute', 'Unmute'), tip: lab(micOn && !micFail, 'Mute (M)', 'Unmute (M)'), cls: lab(micOn && !micFail, '', 'off'), onClick: toggleMic })
  const camCtl = Ctl({ n: lab(sendingCam, 'video', 'videooff'), label: 'Camera', aria: lab(sendingCam, 'Turn camera off', 'Turn camera on'), tip: lab(sendingCam, 'Turn camera off (V)', 'Turn camera on (V)'), cls: lab(sendingCam, '', 'off'), disabled: camBusy && !sendingCam, onClick: toggleCam })
  // ---------- the small window: drag it by its top edge, press it to come back
  const [at, setAt] = useState<{ left: number; top: number } | null>(null), grab = useRef<{ x: number; y: number } | null>(null)
  const back = () => nav('/meet/' + mid)
  const drag = {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => { if ((e.target as HTMLElement).closest('button')) return; const r = roomEl.current!.getBoundingClientRect(); grab.current = { x: e.clientX - r.left, y: e.clientY - r.top }; e.currentTarget.setPointerCapture(e.pointerId) },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => { const g = grab.current, r = roomEl.current; if (g && r) setAt({ left: Math.max(4, Math.min(innerWidth - r.offsetWidth - 4, e.clientX - g.x)), top: Math.max(4, Math.min(innerHeight - r.offsetHeight - 4, e.clientY - g.y)) }) },
    onPointerUp: () => { grab.current = null }, onPointerCancel: () => { grab.current = null },
  }
  const miniTop = (sub: string) => <header className="room-top" {...drag}><div className="rt-name"><b>{callTo || title}</b><span>{sub}</span></div>
    <button className="icon-btn" onClick={back} aria-label={`Return to the ${word}`} title={`Return to the ${word}`}><Icon n="expand" size={17} /></button></header>
  const banner = warn && <div className="rbanner" role="alert"><Icon n={micFail && !camFail ? 'micoff' : 'videooff'} size={18} /><span>{warn}</span>
    <button onClick={() => { if (camOn && camFail) openCam(); if (micFail) openMic().then(ok => ok && setMicOn(true)) }} disabled={camBusy}>{camBusy ? 'Trying…' : 'Try again'}</button><button className="icon-btn" aria-label="Hide this message" onClick={() => setHideWarn(true)}><Icon n="x" size={16} /></button></div>
  const wrap = (cls: string, body: any) => createPortal(<div ref={roomEl} className={'room ' + cls + (mini ? ' mini' : '') + (theatre && !cls ? ' cine' + (quiet && !side && !more ? ' quiet' : '') : '')} style={mini && at ? { ...at, right: 'auto', bottom: 'auto' } : undefined} role={mini ? 'region' : undefined} aria-label={mini ? `Current ${word}` : undefined}>{body}{dlg === 'share' && <ShareDialog load={() => desk().screen.sources()} onShare={startShare} onClose={() => setDlg('')} />}{dlg === 'devices' && <DeviceDialog out={'setSinkId' in HTMLMediaElement.prototype} onPick={pickDevice} onClose={() => setDlg('')} />}</div>, document.body)

  if (err) return wrap('lobby', <div className="lobby-card"><h2>{/ended/i.test(err) ? 'Call ended' : isCallRoom ? 'Call' : 'Could not open this'}</h2><p className="muted">{err}</p><div className="acts"><button className="btn" onClick={() => nav(isCallRoom ? '/calls' : '/calendar')}>{isCallRoom ? 'Back to calls' : 'Back to calendar'}</button></div></div>)

  if (calling) return wrap('calling', <>
    {mini ? miniTop(declined ? 'Declined your call' : noAnswer ? 'No answer' : lineText || 'Calling…') : banner}
    <div className="ring-stage"><div className={'call-ava' + (noAnswer || shut ? '' : ' pulse')}><Ava p={{ name: callTo || title, pastel_color: '#f3dfb0' } as any} size={mini ? 64 : 128} /></div>
      <h1>{callTo || title}</h1>{lineText && !noAnswer && !declined && <div className="ring-why" role="status"><Icon n={line === 'presenting' ? 'screen' : line === 'dnd' ? 'belloff' : 'phone'} size={18} />{lineText}</div>}<p role="status">{declined ? 'Declined your call' : noAnswer ? 'No answer' : lineMore || (media === 'idle' ? 'Starting the call…' : 'Calling…')}</p></div>
    {mine.on && !mini && <div className="ring-self"><Tile t={mine} size={56} cls="" out={out} /></div>}
    <div className="room-bar">{!noAnswer && <>{micCtl}{camCtl}</>}{Ctl({ n: 'hangup', label: noAnswer || shut ? 'Close' : 'Cancel', aria: noAnswer || shut ? 'Close' : 'Cancel call', cls: 'end', onClick: leave })}</div></>)

  if (phase === 'lobby') return wrap('lobby', autoJoin.current || isCallRoom && qs.get('join') === '1' ? <div className="ring-stage"><div className="call-ava pulse"><Ava p={{ name: title, pastel_color: '#f3dfb0' } as any} size={112} /></div><h1>{title}</h1><p role="status">Connecting…</p></div> : <div className="lobby-card">
    <h2>{title}</h2>
    {meeting && !isCallRoom && <p className="muted">{new Date(meeting.start_at).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}, {fmtClock(meeting.start_at)} – {fmtClock(meeting.end_at)}, organised by {meeting.organizer_name}</p>}
    <div className="preview"><Tile t={{ ...mine, label: me.name }} size={84} cls="" out={out} /></div>
    {!secure && <div className="notice">Camera, microphone and recording need a secure (HTTPS) address. You can still join to watch, listen and chat.</div>}
    {secure && warn && <div className="notice">{warn} You can still join.</div>}
    <div className="lobby-ctl">{micCtl}{camCtl}{Ctl({ n: 'settings', label: 'Devices', aria: 'Devices', onClick: () => setDlg('devices') })}</div>
    <div className="acts"><button className="btn ghost" onClick={() => { stopAll(); nav(isCallRoom ? '/calls' : '/calendar') }}>Cancel</button><button className="btn" disabled={media === 'idle'} onClick={join}><Icon n={isCallRoom ? 'phone' : 'video'} size={16} /> Join now</button></div>
  </div>)

  const draw = (t: TileData, cls: string, size: number) => <Tile key={t.key} t={t} cls={cls} size={size} out={out} onFull={cls === 'main' && big && !mini ? toggleCine : undefined} full={theatre} pinned={pin === t.key} onPin={n > 2 || (!t.local && pin) ? () => setPin(pin === t.key ? '' : t.key) : undefined} />
  return wrap('', <>
    {theatre ? null : mini ? miniTop(sharing ? `${fmtDur(secs)}, you are sharing` : fmtDur(secs)) : <header className="room-top">
      <button className="rt-add rt-back" onClick={() => nav(meeting?.chat_id ? '/chat/' + meeting.chat_id : '/chat')} title={`Use the rest of the app. The ${word} continues in a small window`} aria-label={`Back to the app, the ${word} continues`}><Icon n="back" size={18} /><span>Back to app</span></button>
      <div className="rt-name"><b>{title}</b><span>{fmtDur(secs)}{n > 2 || !isCallRoom ? `, ${n} ${n === 1 ? 'person' : 'people'}` : ''}</span></div>
      {recBy && <span className="recbadge"><i /> {recBy === me.id ? 'You are recording' : `${recName || 'Someone'} is recording`}</span>}
      <button className="rt-add" onClick={() => { setSide('people'); setAdding(true) }} aria-label="Add people"><Icon n="userplus" size={18} /><span>Add people</span></button>
    </header>}
    {sharing && !mini && <div className="rshare" role="status"><Icon n="screen" size={18} /><span>You are sharing {sharing === 'your screen' ? sharing : <b>{sharing}</b>}. Everyone in the {word} can see it.</span><button onClick={stopShare}>Stop sharing</button></div>}
    {mini ? null : offline ? <div className="rbanner" role="alert"><Icon n="refresh" size={18} /><span>Your internet connection dropped. Trying to get you back…</span></div> : banner}
    <div className="room-main" onClick={mini ? back : undefined}>
      <div className={'room-stage ' + (pip ? 'pip' : focus ? 'focus' + (big ? ' share' : '') : 'g' + Math.min(n, 9))} data-n={n}>
        {n === 1 && <div className="ring-stage">{lostName ? <><div className="call-ava pulse"><Ava p={{ name: lostName, pastel_color: '#f3dfb0' } as any} size={112} /></div><h1>{lostName}</h1><p role="status">Lost connection. Waiting for them to come back…</p></>
          : <><h1>{isCallRoom ? 'Waiting for others' : 'You are the first one here'}</h1><p>{isCallRoom ? 'They will appear here when they answer.' : 'Others will appear here as they join. Use Add people to ask someone in now.'}</p></>}</div>}
        {focus ? <>{draw(focus, 'main', 120)}<div className="strip">{tiles.filter(t => t !== focus).map(t => draw(t, '', 48))}</div></>
          : tiles.map(t => draw(t, pip ? (t.local ? 'self' : 'main') : '', pip ? (t.local ? 48 : 144) : n > 4 ? 72 : 96))}
      </div>
      {side && !mini && <aside className="room-side" aria-label={side === 'chat' ? 'Chat' : 'People'}>
        <div className="info-top"><h3>{side === 'chat' ? (isCallRoom ? 'Call chat' : 'Meeting chat') : adding ? 'Add people' : 'People'}</h3><button className="icon-btn" aria-label="Close" onClick={() => { setSide(''); setAdding(false) }}><Icon n="x" size={18} /></button></div>
        {side === 'people' ? <div className="plist">
          {!adding ? <>{parts.map(p => { const st = p.id === me.id ? { mic: micOn && !micFail, cam: sendingCam ? 1 : 0, screen: !!sharing } : readState(p.state); return <div key={p.id} className="prow"><Ava p={p} size={36} /><span><b>{p.name}{p.id === me.id && ' (you)'}</b><small>{st?.screen ? 'Sharing screen' : p.title || 'User'}</small></span>{st && <span className="pst"><span className={st.screen || st.cam === 1 ? '' : 'no'} title={st.screen ? 'Sharing screen' : st.cam === 1 ? 'Camera on' : 'Camera off'}><Icon n={st.screen ? 'screen' : st.cam === 1 ? 'video' : 'videooff'} size={17} /></span><span className={st.mic ? '' : 'no'} title={st.mic ? 'Microphone on' : 'Muted'}><Icon n={st.mic ? 'mic' : 'micoff'} size={17} /></span></span>}</div> })}
            <button className="btn" onClick={() => setAdding(true)}><Icon n="userplus" size={16} /> Add people</button></>
            : <><input value={q} placeholder="Search by name" autoFocus onChange={e => setQ(e.target.value)} />
              <div className="pfound">{found.filter(f => f.id !== me.id && !parts.some(p => p.id === f.id)).map(f => <label key={f.id} className="prow">
                <input type="checkbox" checked={picked.includes(f.id)} onChange={() => setPicked(v => v.includes(f.id) ? v.filter(i => i !== f.id) : [...v, f.id])} />
                <Ava p={f} size={32} online={!!(f as any).online} status={(f as any).status} /><span><b>{f.name}</b><small>{['incall', 'presenting', 'dnd'].includes((f as any).status) ? STATUS_TEXT[(f as any).status] : f.title || 'User'}</small></span></label>)}</div>
              <div className="acts"><button className="btn ghost" onClick={() => { setAdding(false); setPicked([]) }}>Back</button><button className="btn" disabled={!picked.length} onClick={addPeople}>Call {picked.length || ''} selected</button></div></>}
        </div> : <>
          <div className="rchat">{!msgs.length && <div className="empty">Messages here are visible to everyone in the {word}.</div>}
            {msgs.map(m => <div key={m.id} className={'rmsg' + (m.user_id === me.id ? ' mine' : '')}><b>{m.user_id === me.id ? 'You' : m.name}</b><span>{m.body}</span></div>)}<div ref={chatEnd} /></div>
          <div className="cin"><input value={text} placeholder="Type a message" autoFocus onChange={e => setText(e.target.value)} onKeyDown={e => e.key === 'Enter' && say()} /><button className="btn send" aria-label="Send" disabled={!text.trim()} onClick={say}><Icon n="send" size={18} /></button></div></>}
      </aside>}
    </div>
    <div className="room-bar">
      {micCtl}{camCtl}
      {canShare() && (!mini || sharing) && Ctl({ n: 'screen', label: sharing ? 'Stop' : 'Share', aria: 'Share screen', tip: sharing ? 'Stop sharing' : 'Share your screen', cls: sharing ? 'on' : '', pressed: !!sharing, onClick: share })}
      {!mini && <><i className="sep" />
      {Ctl({ n: 'chat', label: 'Chat', aria: 'Chat', cls: side === 'chat' ? 'on' : '', badge: unread, pressed: side === 'chat', onClick: () => openSide('chat') })}
      {Ctl({ n: 'users', label: 'People', aria: 'People', cls: side === 'people' ? 'on' : '', pressed: side === 'people', onClick: () => openSide('people') })}
      <div className="rmore">{Ctl({ n: recording ? 'record' : 'more', label: 'More', aria: 'More', cls: recording ? 'rec' : more ? 'on' : '', onClick: () => setMore(m => !m) })}
        {more && <><div className="rmore-bg" onClick={() => setMore(false)} /><div className="rmenu" role="menu">
          <button role="menuitem" disabled={saving || (!!recBy && recBy !== me.id)} onClick={toggleRec}><Icon n={recording ? 'stop' : 'record'} size={18} /><span>{recording ? 'Stop recording' : 'Record'}{recBy && recBy !== me.id && <small>{recName} is recording</small>}</span></button>
          <button role="menuitem" onClick={() => { setMore(false); setDlg('devices') }}><Icon n="settings" size={18} /><span>Camera, mic and speaker</span></button>
          {document.fullscreenEnabled && <button role="menuitem" onClick={() => { setMore(false); fullscreen() }}><Icon n="expand" size={18} /><span>{full ? 'Exit full screen' : 'Full screen'}</span></button>}</div></>}</div></>}
      {Ctl({ n: 'hangup', label: 'Leave', aria: 'Leave', cls: 'end', disabled: saving, onClick: leave })}
    </div>
    {saving && <div className="room-saving" role="status">Saving the recording…</div>}
  </>)
}
