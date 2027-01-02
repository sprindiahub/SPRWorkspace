import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, auth, fmtClock, fmtDur, Meeting, User } from '../api'
import { Icon } from '../icons'
import { Ava, toast } from '../ui'
import { startRing, stopRing } from '../ring'

type Part = { id: number; sid: string; joined_at: string; name: string; pastel_color: string; title?: string | null }
type Sig = { id: number; from_user: number; sid: string; kind: 'offer' | 'answer' | 'ice'; payload: string }
type RMsg = { id: number; body: string; created_at: string; user_id: number; name: string }
type Peer = { pc: RTCPeerConnection; uid: number; sid: string; stream: MediaStream; queue: RTCIceCandidateInit[]; ready: boolean; vSender: RTCRtpSender | null; aSender: RTCRtpSender | null }

const secure = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia

function Video({ stream, muted, mirror, fit }: { stream: MediaStream | null; muted?: boolean; mirror?: boolean; fit?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => { if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream }, [stream])
  return <video ref={ref} autoPlay playsInline muted={muted} style={{ transform: mirror ? 'scaleX(-1)' : undefined, objectFit: fit ? 'contain' : 'cover' }} />
}

function RemoteAudio({ stream }: { stream: MediaStream | null }) {
  const ref = useRef<HTMLAudioElement>(null)
  useEffect(() => {
    const a = ref.current; if (!a) return
    if (a.srcObject !== stream) a.srcObject = stream
    const go = () => a.play().catch(() => {})
    go(); const t = setInterval(() => { if (a.paused && stream?.getAudioTracks().length) go() }, 1500)
    window.addEventListener('pointerdown', go, { once: true })
    return () => { clearInterval(t); window.removeEventListener('pointerdown', go) }
  }, [stream])
  return <audio ref={ref} autoPlay />
}

export default function MeetingRoom({ me }: { me: User }) {
  const { id } = useParams(), nav = useNavigate(), mid = Number(id), audioOnly = new URLSearchParams(location.search).get('audio') === '1'
  const [meeting, setMeeting] = useState<Meeting | null>(null), [phase, setPhase] = useState<'lobby' | 'in'>('lobby'), [err, setErr] = useState('')
  const [micOn, setMicOn] = useState(true), [camOn, setCamOn] = useState(!audioOnly), [sharing, setSharing] = useState(false), [media, setMedia] = useState<'idle' | 'ok' | 'none'>('idle')
  const [localView, setLocalView] = useState<MediaStream | null>(null), [, bump] = useState(0), [parts, setParts] = useState<Part[]>([])
  const [side, setSide] = useState<'' | 'chat' | 'people'>(''), [msgs, setMsgs] = useState<RMsg[]>([]), [text, setText] = useState(''), [unread, setUnread] = useState(0)
  const [recBy, setRecBy] = useState<number | null>(null), [recName, setRecName] = useState<string | null>(null), [recording, setRecording] = useState(false), [saving, setSaving] = useState(false)
  const [secs, setSecs] = useState(0)
  const isCall = new URLSearchParams(location.search).get('call') === '1', callTo = new URLSearchParams(location.search).get('to') || 'them'
  const [answered, setAnswered] = useState(false), [noAnswer, setNoAnswer] = useState(false)
  const isCallRoom = isCall || !!meeting?.instant, hadOthers = useRef(false), alone = useRef(0)
  const [adding, setAdding] = useState(false), [q, setQ] = useState(''), [found, setFound] = useState<User[]>([]), [picked, setPicked] = useState<number[]>([])

  const local = useRef<MediaStream | null>(null), camTrack = useRef<MediaStreamTrack | null>(null), screenTrack = useRef<MediaStreamTrack | null>(null)
  const peers = useRef(new Map<string, Peer>()), cursor = useRef({ sig: 0, msg: 0 }), mySid = useRef(''), ice = useRef<RTCIceServer[]>([])
  const alive = useRef(false), joinedAt = useRef(0), sideRef = useRef(side), recRef = useRef<{ rec: MediaRecorder; chunks: Blob[]; stop: () => Promise<void>; hook: (k: string, s: MediaStream) => void; t0: number } | null>(null)
  const callRoomRef = useRef(false), chatIdRef = useRef<number | null>(null)
  chatIdRef.current = meeting?.chat_id ?? null
  const tick = () => bump(n => n + 1)
  sideRef.current = side

  // ---------- media
  const getMedia = useCallback(async () => {
    if (!secure) { setMedia('none'); return }
    let s: MediaStream | null = null
    try { s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: audioOnly ? false : { width: 1280, height: 720 } }) }
    catch {
      try { s = await navigator.mediaDevices.getUserMedia({ audio: true }) } catch { /* no devices or denied */ }
    }
    if (!s) { setMedia('none'); return }
    local.current = s; camTrack.current = s.getVideoTracks()[0] || null
    setLocalView(new MediaStream(camTrack.current ? [camTrack.current] : [])); setMedia('ok')
    if (!camTrack.current) setCamOn(false)
    if (!s.getAudioTracks().length) setMicOn(false)
  }, [])

  useEffect(() => {
    api.get<{ meeting: Meeting }>(`/meetings/${mid}`).then(r => setMeeting(r.meeting)).catch(e => setErr(e.message))
    getMedia()
    document.body.classList.add('in-room')
    return () => { document.body.classList.remove('in-room'); if (!alive.current) local.current?.getTracks().forEach(t => t.stop()) }
  }, [mid, getMedia])

  const videoTrack = () => screenTrack.current || (camTrack.current && camTrack.current.readyState === 'live' ? camTrack.current : null)
  const audioTrack = () => local.current?.getAudioTracks()[0] || null
  useEffect(() => { const t = audioTrack(); if (t) t.enabled = micOn }, [micOn, media])
  useEffect(() => { if (camTrack.current) camTrack.current.enabled = camOn }, [camOn, media])

  // ---------- peers
  const send = (to: number, kind: string, payload: string) => api.post(`/meetings/${mid}/signal`, { to, kind, payload }).catch(() => {})
  const makePeer = (uid: number, sid: string, offerer: boolean): Peer => {
    const pc = new RTCPeerConnection({ iceServers: ice.current })
    const peer: Peer = { pc, uid, sid, stream: new MediaStream(), queue: [], ready: false, vSender: null, aSender: null }
    // The offerer adds its own transceivers. The answerer must use the ones created by the offer (see attachLocal), or it would send nothing.
    if (offerer) { pc.addTransceiver('audio', { direction: 'sendrecv' }); pc.addTransceiver('video', { direction: 'sendrecv' }); attachLocal(peer) }
    pc.onicecandidate = e => { if (e.candidate) send(uid, 'ice', JSON.stringify(e.candidate)) }
    pc.ontrack = e => { peer.stream = new MediaStream(pc.getReceivers().map(r => r.track).filter(Boolean)); e.track.onmute = e.track.onunmute = tick; tick() }
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') drop(`${uid}:${sid}`); tick() }
    peers.current.set(`${uid}:${sid}`, peer)
    return peer
  }
  const attachLocal = (peer: Peer) => {
    for (const t of peer.pc.getTransceivers()) {
      const k = t.receiver.track.kind, tr = k === 'audio' ? audioTrack() : videoTrack()
      try { t.direction = 'sendrecv' } catch { /* stopped */ }
      if (k === 'audio') peer.aSender = t.sender; else peer.vSender = t.sender
      if (tr) t.sender.replaceTrack(tr).catch(() => {})
    }
  }
  const drop = (key: string) => { const p = peers.current.get(key); if (!p) return; try { p.pc.close() } catch { /* closed */ } peers.current.delete(key); tick() }
  const flush = async (p: Peer) => { p.ready = true; for (const c of p.queue.splice(0)) await p.pc.addIceCandidate(c).catch(() => {}) }

  const onSignal = async (s: Sig) => {
    const key = `${s.from_user}:${s.sid}`
    try {
      if (s.kind === 'offer') {
        drop(key)
        const p = makePeer(s.from_user, s.sid, false)
        await p.pc.setRemoteDescription(JSON.parse(s.payload)); attachLocal(p); await flush(p)
        const a = await p.pc.createAnswer(); await p.pc.setLocalDescription(a)
        send(s.from_user, 'answer', JSON.stringify(p.pc.localDescription))
      } else if (s.kind === 'answer') {
        const p = peers.current.get(key); if (!p) return
        await p.pc.setRemoteDescription(JSON.parse(s.payload)); await flush(p)
      } else {
        const p = peers.current.get(key); if (!p) return
        const c = JSON.parse(s.payload)
        if (p.ready) await p.pc.addIceCandidate(c).catch(() => {}); else p.queue.push(c)
      }
    } catch { /* a bad signal must not stop the room */ }
  }

  const reconcile = async (list: Part[]) => {
    const mine = list.find(p => p.id === me.id); if (!mine) return
    const keys = new Set(list.filter(p => p.id !== me.id).map(p => `${p.id}:${p.sid}`))
    for (const k of [...peers.current.keys()]) if (!keys.has(k)) drop(k)
    for (const p of list) {
      if (p.id === me.id) continue
      const key = `${p.id}:${p.sid}`
      const older = p.joined_at < mine.joined_at || (p.joined_at === mine.joined_at && p.id < me.id)
      if (older && !peers.current.has(key)) {
        const peer = makePeer(p.id, p.sid, true)
        try { const o = await peer.pc.createOffer(); await peer.pc.setLocalDescription(o); send(p.id, 'offer', JSON.stringify(peer.pc.localDescription)) } catch { drop(key) }
      }
    }
    recRef.current && peers.current.forEach((p, k) => recRef.current!.hook(k, p.stream))
  }

  // ---------- join / poll / leave
  const poll = useCallback(async () => {
    if (!alive.current) return
    try {
      const r = await api.get<{ sid: string; participants: Part[]; signals: Sig[]; messages: RMsg[]; recording_by: number | null; recording_name: string | null; cancelled: boolean; declined?: number[] }>(`/meetings/${mid}/poll?sig=${cursor.current.sig}&msg=${cursor.current.msg}`)
      if (!alive.current) return
      if (r.cancelled) { toast('This meeting was cancelled'); await leave(); return }
      mySid.current = r.sid; setParts(r.participants); setRecBy(r.recording_by); setRecName(r.recording_name)
      for (const s of r.signals) { cursor.current.sig = Math.max(cursor.current.sig, s.id); await onSignal(s) }
      if (r.messages.length) {
        cursor.current.msg = Math.max(cursor.current.msg, ...r.messages.map(m => m.id))
        setMsgs(old => { const mp = new Map(old.map(x => [x.id, x])); r.messages.forEach(x => mp.set(x.id, x)); return [...mp.values()].sort((a, b) => a.id - b.id) })
        if (sideRef.current !== 'chat') setUnread(n => n + r.messages.filter(m => m.user_id !== me.id).length)
      }
      await reconcile(r.participants)
      // Someone pressed Decline: say so, and stop ringing once nobody is left to answer
      const no = (r.declined || []).filter(i => i !== me.id && !r.participants.some(p => p.id === i)), ppl = (meetingRef.current?.attendees || []).filter(a => a.id !== me.id)
      if (callRoomRef.current && no.length) {
        no.filter(i => !told.current.has(i)).forEach(i => { told.current.add(i); const n = ppl.find(a => a.id === i)?.name; if (n && (hadOthers.current || ppl.length > 1)) toast(`${n} declined the call`) })
        if (!hadOthers.current && r.participants.length < 2 && ppl.length > 0 && ppl.every(a => no.includes(a.id))) { setDeclined(true); setNoAnswer(true) }
      }
      // A call ends when only one person is left (2 people: whoever hangs up ends it for both; 3+: the rest carry on).
      if (callRoomRef.current) {
        if (r.participants.length > 1) { hadOthers.current = true; alone.current = 0 }
        else if (hadOthers.current && ++alone.current >= 2) { toast('Call ended'); await leave(); return }
      }
    } catch (e: any) {
      if (/Join the meeting first/i.test(e.message)) { await rejoin() }
    }
  }, [mid])

  const [declined, setDeclined] = useState(false), told = useRef(new Set<number>()), meetingRef = useRef<Meeting | null>(null)
  meetingRef.current = meeting
  const loopRef = useRef<number>()
  const startLoop = () => { clearTimeout(loopRef.current); const run = async () => { await poll(); if (alive.current) loopRef.current = window.setTimeout(run, 1500) }; run() }

  const doJoin = async () => {
    const r = await api.post<{ sid: string; ice: RTCIceServer[]; signal_after: number; msg_after: number }>(`/meetings/${mid}/join`)
    ice.current = r.ice || []; mySid.current = r.sid; cursor.current = { sig: r.signal_after, msg: r.msg_after }
  }
  const rejoin = async () => { peers.current.forEach((_, k) => drop(k)); try { await doJoin() } catch (e: any) { toast(e.message) } }
  const join = async () => {
    try { await doJoin() } catch (e: any) { setErr(e.message); return }
    alive.current = true; joinedAt.current = Date.now(); setPhase('in'); startLoop()
  }

  const autoJoin = useRef(new URLSearchParams(location.search).get('join') === '1')
  useEffect(() => { if (autoJoin.current && phase === 'lobby' && media !== 'idle' && meeting) { autoJoin.current = false; join() } }, [media, meeting, phase])

  const leave = async () => {
    alive.current = false; clearTimeout(loopRef.current)
    if (recRef.current) { setSaving(true); await recRef.current.stop().catch(() => {}); setSaving(false) }
    peers.current.forEach((_, k) => drop(k))
    local.current?.getTracks().forEach(t => t.stop()); screenTrack.current?.stop()
    await api.post(`/meetings/${mid}/leave`).catch(() => {})
    nav(chatIdRef.current ? '/chat/' + chatIdRef.current : callRoomRef.current ? '/chat' : '/calendar', { replace: true })
  }
  useEffect(() => {
    const bye = () => { if (alive.current) fetch(`/api/meetings/${mid}/leave`, { method: 'POST', keepalive: true, headers: { Authorization: 'Bearer ' + auth.token() } }).catch(() => {}) }
    window.addEventListener('pagehide', bye)
    return () => { window.removeEventListener('pagehide', bye); if (alive.current) { alive.current = false; clearTimeout(loopRef.current); peers.current.forEach((_, k) => drop(k)); bye() } }
  }, [mid])
  useEffect(() => { if (phase !== 'in') return; const t = setInterval(() => setSecs(Math.floor((Date.now() - joinedAt.current) / 1000)), 1000); return () => clearInterval(t) }, [phase])

  // ---------- controls
  const swapVideo = (t: MediaStreamTrack | null) => { peers.current.forEach(p => p.vSender?.replaceTrack(t).catch(() => {})); setLocalView(new MediaStream(t ? [t] : [])) }
  const toggleCam = async () => {
    if (sharing) return toast('Stop sharing your screen first')
    if (camTrack.current && camTrack.current.readyState === 'live') { setCamOn(v => !v); return }
    if (!secure) return toast('Camera needs a secure (HTTPS) connection')
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } }), t = s.getVideoTracks()[0]
      camTrack.current = t; local.current?.addTrack(t); if (!local.current) local.current = s
      setCamOn(true); setMedia('ok'); swapVideo(t)
    } catch { toast('Could not start the camera') }
  }
  const toggleMic = async () => {
    if (!audioTrack()) {
      if (!secure) return toast('Microphone needs a secure (HTTPS) connection')
      try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }), t = s.getAudioTracks()[0]; if (!local.current) local.current = new MediaStream(); local.current.addTrack(t); peers.current.forEach(p => p.aSender?.replaceTrack(t).catch(() => {})); setMicOn(true); setMedia('ok') }
      catch { toast('Could not start the microphone') }
      return
    }
    setMicOn(v => !v)
  }
  const mixed = useRef<{ ctx: AudioContext; track: MediaStreamTrack } | null>(null)
  const [picker, setPicker] = useState<null | { id: string; name: string; screen: boolean; thumb: string }[]>(null)
  const [pickId, setPickId] = useState(''), [withAudio, setWithAudio] = useState(false)
  const stopShare = () => {
    screenTrack.current?.stop(); screenTrack.current = null; setSharing(false); swapVideo(videoTrack())
    if (mixed.current) { mixed.current.ctx.close().catch(() => {}); mixed.current = null; peers.current.forEach(p => p.aSender?.replaceTrack(audioTrack()).catch(() => {})) }
  }
  const share = async () => {
    if (sharing) return stopShare()
    if (!navigator.mediaDevices?.getDisplayMedia) return toast('Screen sharing is not available on this device')
    const dk = (window as any).sprDesktop
    if (dk?.screen) {   // desktop app: choose a screen or window ourselves
      try { const l = await dk.screen.sources(); setPicker(l); setPickId(l[0]?.id || ''); setWithAudio(false) } catch { toast('Could not list screens') }
      return
    }
    await startShare(false)
  }
  const startShare = async (audio: boolean, id?: string) => {
    const dk = (window as any).sprDesktop
    try {
      if (id) await dk.screen.pick(id, audio)
      const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio }), t = s.getVideoTracks()[0]
      screenTrack.current = t; setSharing(true); swapVideo(t)
      t.onended = stopShare
      const sa = s.getAudioTracks()[0]
      if (sa) {   // computer sound + your microphone, mixed into the one audio the others hear
        const ctx = new AudioContext(), dest = ctx.createMediaStreamDestination()
        ctx.createMediaStreamSource(new MediaStream([sa])).connect(dest)
        const mic = audioTrack(); if (mic) ctx.createMediaStreamSource(new MediaStream([mic])).connect(dest)
        const mt = dest.stream.getAudioTracks()[0]; mixed.current = { ctx, track: mt }
        peers.current.forEach(p => p.aSender?.replaceTrack(mt).catch(() => {}))
      }
    } catch { /* cancelled */ }
  }
  const say = async () => { const body = text.trim(); if (!body) return; setText(''); api.post(`/meetings/${mid}/messages`, { body }).then(poll).catch(e => toast(e.message)) }

  // ---------- recording (this browser records the room and uploads it)
  const startRec = async () => {
    if (!window.MediaRecorder) return toast('Recording is not supported in this browser')
    try { await api.post(`/meetings/${mid}/recording`, { on: true }) } catch (e: any) { return toast(e.message) }
    const cv = document.createElement('canvas'); cv.width = 1280; cv.height = 720
    const g = cv.getContext('2d')!, ac = new AudioContext(), dest = ac.createMediaStreamDestination(), hooked = new Set<string>()
    const hook = (k: string, s: MediaStream) => { if (hooked.has(k) || !s.getAudioTracks().length) return; hooked.add(k); ac.createMediaStreamSource(new MediaStream(s.getAudioTracks())).connect(dest) }
    const lt = audioTrack(); if (lt) ac.createMediaStreamSource(new MediaStream([lt])).connect(dest)
    peers.current.forEach((p, k) => hook(k, p.stream))
    const draw = setInterval(() => {
      const vids = [...document.querySelectorAll<HTMLVideoElement>('.room-stage video')].filter(v => v.readyState >= 2 && v.videoWidth > 0)
      g.fillStyle = '#12060e'; g.fillRect(0, 0, cv.width, cv.height)
      const n = vids.length || 1, cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols), w = cv.width / cols, h = cv.height / rows
      vids.forEach((v, i) => { const sc = Math.min(w / v.videoWidth, h / v.videoHeight), dw = v.videoWidth * sc, dh = v.videoHeight * sc; g.drawImage(v, (i % cols) * w + (w - dw) / 2, Math.floor(i / cols) * h + (h - dh) / 2, dw, dh) })
    }, 100)
    const stream = new MediaStream([...cv.captureStream(15).getVideoTracks(), ...dest.stream.getAudioTracks()])
    const mime = ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find(m => MediaRecorder.isTypeSupported(m))
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 1500000 } : undefined), chunks: Blob[] = [], t0 = Date.now()
    rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
    const stop = () => new Promise<void>(res => {
      rec.onstop = async () => {
        clearInterval(draw); ac.close().catch(() => {}); recRef.current = null; setRecording(false)
        const blob = new Blob(chunks, { type: rec.mimeType || 'video/webm' }), seconds = Math.round((Date.now() - t0) / 1000)
        await api.post(`/meetings/${mid}/recording`, { on: false }).catch(() => {})
        if (blob.size > 0) {
          const fd = new FormData(); fd.append('file', blob, 'meeting.' + (blob.type.includes('mp4') ? 'mp4' : 'webm')); fd.append('seconds', String(seconds))
          try { const r = await fetch(`/api/meetings/${mid}/recordings`, { method: 'POST', headers: { Authorization: 'Bearer ' + auth.token() }, body: fd }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || 'Upload failed'); toast('Recording saved to the meeting') }
          catch (e: any) { toast(e.message || 'Recording could not be saved') }
        }
        res()
      }
      if (rec.state !== 'inactive') rec.stop(); else rec.onstop!(new Event('stop'))
    })
    rec.start(5000); recRef.current = { rec, chunks, stop, hook, t0 }; setRecording(true)
  }
  const toggleRec = async () => { if (recording) { setSaving(true); await recRef.current?.stop(); setSaving(false) } else startRec() }

  // ---------- render
  const tiles: { key: string; name: string; color: string; stream: MediaStream | null; local?: boolean; cam: boolean; st?: string }[] = []
  const lv = !!localView?.getVideoTracks().length && (camOn || sharing)
  tiles.push({ key: 'me', name: 'You', color: (me as any).pastel_color, stream: localView, local: true, cam: lv })
  for (const p of parts) {
    if (p.id === me.id) continue
    const pr = peers.current.get(`${p.id}:${p.sid}`), vt = pr?.stream.getVideoTracks()[0]
    tiles.push({ key: `${p.id}:${p.sid}`, name: p.name, color: p.pastel_color, stream: pr?.stream || null, cam: !!vt && !vt.muted && vt.readyState === 'live', st: pr ? pr.pc.connectionState : 'new' })
  }
  useEffect(() => {
    if (!adding) return
    const t = setTimeout(() => api.get<{ people: User[] }>(`/people?q=${encodeURIComponent(q)}&limit=12`).then(r => setFound(((r as any).people || r) as User[])).catch(() => {}), 200)
    return () => clearTimeout(t)
  }, [adding, q])
  const addPeople = async () => {
    if (!picked.length) return
    try { const r = await api.post<{ added: number }>(`/meetings/${mid}/invite`, { user_ids: picked }); toast(r.added ? `Calling ${r.added} ${r.added === 1 ? 'person' : 'people'}…` : 'They are already in the call') ; setPicked([]); setAdding(false); setQ('') }
    catch (e: any) { toast(e.message) }
  }
  const closeSide = () => setSide('')
  const openSide = (s: 'chat' | 'people') => { setSide(side === s ? '' : s); if (s === 'chat') setUnread(0) }

  callRoomRef.current = isCallRoom
  const calling = isCall && !answered
  useEffect(() => { if (isCall && tiles.length > 1) setAnswered(true) }, [tiles.length])
  useEffect(() => {
    if (!calling || noAnswer || err) { stopRing(); return }
    startRing(); const t = setTimeout(() => { stopRing(); setNoAnswer(true) }, 45000)
    return () => { clearTimeout(t); stopRing() }
  }, [calling, noAnswer, err])
  // After "declined" or "no answer" the call closes by itself and returns to the chat
  useEffect(() => { if (!calling || !noAnswer) return; const t = setTimeout(leave, 3000); return () => clearTimeout(t) }, [calling, noAnswer])
  const keys = useRef<(k: string) => void>(() => {}); keys.current = k => { k === 'm' ? toggleMic() : toggleCam() }
  useEffect(() => {
    if (phase !== 'in') return
    const h = (e: KeyboardEvent) => { const k = e.key.toLowerCase(); if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || (k !== 'm' && k !== 'v') || (e.target as HTMLElement).closest?.('input,textarea,select,[contenteditable]')) return; e.preventDefault(); keys.current(k) }
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h)
  }, [phase])
  if (calling) return <div className="room lobby calling"><div className="lobby-card" style={{ textAlign: 'center', alignItems: 'center' }}>
    <div className={'call-ava' + (noAnswer ? '' : ' pulse')}><Ava p={{ name: callTo, pastel_color: '#f3dfb0' } as any} size={96} /></div>
    <h2 style={{ margin: '14px 0 4px' }}>{callTo}</h2>
    <p className="muted">{declined ? 'Declined your call' : noAnswer ? 'No answer' : media === 'idle' ? 'Starting the call…' : 'Calling…'}</p>
    <div className="row" style={{ justifyContent: 'center', gap: 12, marginTop: 18 }}>
      <button className="rbtn end" aria-label={noAnswer ? 'Close' : 'Cancel call'} title={noAnswer ? 'Close' : 'Cancel call'} onClick={leave}><Icon n="hangup" /></button></div>
  </div></div>
  if (err) return <div className="room lobby"><div className="lobby-card"><h2>Meeting</h2><p className="muted">{err}</p><button className="btn" onClick={() => nav('/calendar')}>Back to calendar</button></div></div>

  if (phase === 'lobby') return <div className="room lobby"><div className="lobby-card">
    <h2>{meeting?.title || 'Meeting'}</h2>
    {meeting && <p className="muted">{new Date(meeting.start_at).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}, {fmtClock(meeting.start_at)} – {fmtClock(meeting.end_at)}, organised by {meeting.organizer_name}</p>}
    <div className="preview">{lv ? <Video stream={localView} muted mirror /> : <div className="noprev"><Ava p={me as any} size={84} /></div>}</div>
    {!secure && <div className="notice">Camera, microphone and recording need a secure (HTTPS) connection, which this address does not have yet. You can still join to watch, listen and chat.</div>}
    {secure && media === 'none' && <div className="notice">No camera or microphone was found or access was blocked. You can still join to watch, listen and chat.</div>}
    <div className="row" style={{ justifyContent: 'center', gap: 10, margin: '12px 0' }}>
      <button className={'rbtn' + (micOn ? '' : ' off')} onClick={toggleMic} aria-label="Microphone"><Icon n={micOn ? 'mic' : 'micoff'} /></button>
      <button className={'rbtn' + (camOn ? '' : ' off')} onClick={toggleCam} aria-label="Camera"><Icon n={camOn ? 'video' : 'videooff'} /></button></div>
    <div className="row" style={{ justifyContent: 'center', gap: 8 }}><button className="btn ghost" onClick={() => { local.current?.getTracks().forEach(t => t.stop()); nav('/calendar') }}>Cancel</button><button className="btn" onClick={join}><Icon n="video" size={16} /> Join now</button></div>
  </div></div>

  const n = tiles.length
  return <div className="room">
    <div className="room-top">
      <b>{meeting?.title || 'Meeting'}</b><span className="muted">{fmtDur(secs)}</span><span className="muted">{parts.length} in the {isCallRoom ? 'call' : 'room'}</span>
      {recBy && <span className="recbadge"><i /> {recBy === me.id ? 'You are recording' : `${recName || 'Someone'} is recording`}</span>}
    </div>
    <div className="room-main">
      <div className={'room-stage g' + Math.min(n, 6) + (isCallRoom && n === 2 ? ' pip' : '')} data-n={n}>
        {tiles.map(t => <div key={t.key} className="tile">
          {t.stream && !!t.stream.getVideoTracks().length && <Video stream={t.stream} muted mirror={t.local && !sharing} fit={t.local && sharing} />}
          {!t.cam && <div className="noprev"><Ava p={{ name: t.local ? me.name : t.name, pastel_color: t.color }} size={n > 2 ? 64 : 110} /></div>}
          {!t.local && t.stream && <RemoteAudio stream={t.stream} />}
          {!t.local && t.st !== 'connected' && <span className="tstate">{t.st === 'failed' || t.st === 'disconnected' ? 'Reconnecting…' : 'Connecting…'}</span>}
          <span className="tname">{t.local && !micOn && <Icon n="micoff" size={13} />}{t.name}</span></div>)}
        {n === 1 && <div className="alone">You are the only one here. Share the link or invite people from the calendar.</div>}
      </div>
      {side && <aside className="room-side">
        <div className="info-top"><h3>{side === 'chat' ? 'Meeting chat' : 'People'}</h3><button className="icon-btn" aria-label="Close" onClick={closeSide}><Icon n="x" size={18} /></button></div>
        {side === 'people' ? <div className="plist" style={{ padding: 8 }}>
          {parts.map(p => <div key={p.id} className="prow"><Ava p={p} size={34} /><span><b>{p.name}{p.id === me.id && ' (you)'}</b><small>{p.title || 'User'}</small></span></div>)}
          <button className="btn" style={{ margin: '10px 0' }} onClick={() => setAdding(a => !a)}><Icon n="userplus" size={16} /> Add people</button>
          {adding && <div>
            <input value={q} placeholder="Search by name" autoFocus onChange={e => setQ(e.target.value)} style={{ width: '100%', marginBottom: 6 }} />
            {found.filter(f => f.id !== me.id && !parts.some(p => p.id === f.id)).map(f => <label key={f.id} className="prow" style={{ cursor: 'pointer' }}>
              <input type="checkbox" checked={picked.includes(f.id)} onChange={() => setPicked(v => v.includes(f.id) ? v.filter(i => i !== f.id) : [...v, f.id])} />
              <Ava p={f} size={30} /><span><b>{f.name}</b><small>{f.title || 'User'}</small></span></label>)}
            <button className="btn" disabled={!picked.length} onClick={addPeople}>Call {picked.length || ''} selected</button>
          </div>}
        </div> : <>
          <div className="rchat">{!msgs.length && <div className="empty">Messages here are visible to everyone in the meeting.</div>}
            {msgs.map(m => <div key={m.id} className={'rmsg' + (m.user_id === me.id ? ' mine' : '')}><b>{m.user_id === me.id ? 'You' : m.name}</b><span>{m.body}</span></div>)}</div>
          <div className="cin" style={{ padding: 8 }}><input value={text} placeholder="Type a message" onChange={e => setText(e.target.value)} onKeyDown={e => e.key === 'Enter' && say()} /><button className="btn send" aria-label="Send" disabled={!text.trim()} onClick={say}><Icon n="send" size={18} /></button></div></>}
      </aside>}
    </div>
    <div className="room-bar">
      <button className={'rbtn' + (micOn ? '' : ' off')} onClick={toggleMic} aria-label={micOn ? 'Mute' : 'Unmute'} title={micOn ? 'Mute (M)' : 'Unmute (M)'}><Icon n={micOn ? 'mic' : 'micoff'} /></button>
      <button className={'rbtn' + (camOn ? '' : ' off')} onClick={toggleCam} aria-label={camOn ? 'Turn camera off' : 'Turn camera on'} title={camOn ? 'Turn camera off (V)' : 'Turn camera on (V)'}><Icon n={camOn ? 'video' : 'videooff'} /></button>
      {picker && <div className="modal-bg" onClick={() => setPicker(null)} style={{ position: 'fixed', inset: 0, background: '#0009', zIndex: 60, display: 'grid', placeItems: 'center' }}>
        <div onClick={e => e.stopPropagation()} style={{ background: '#242424', color: '#fff', borderRadius: 12, padding: 18, width: 'min(760px, 94vw)', maxHeight: '86vh', overflow: 'auto' }}>
          <b style={{ fontSize: 17 }}>Share your screen</b>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10, margin: '12px 0' }}>
            {picker.map(x => <button key={x.id} onClick={() => setPickId(x.id)} style={{ background: pickId === x.id ? '#5b1a3a' : '#333', border: pickId === x.id ? '2px solid #d4a017' : '2px solid transparent', borderRadius: 8, padding: 6, color: '#fff', textAlign: 'left', cursor: 'pointer' }}>
              {x.thumb ? <img src={x.thumb} alt="" style={{ width: '100%', borderRadius: 4, display: 'block' }} /> : <div style={{ height: 100 }} />}
              <div style={{ fontSize: 12, marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.screen && <Icon n="screen" size={13} />} {x.name}</div></button>)}
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14 }}><input type="checkbox" checked={withAudio} onChange={e => setWithAudio(e.target.checked)} /> Share computer sound <small style={{ opacity: .7 }}>(use headphones to avoid echo)</small></label>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14 }}>
            <button className="btn" onClick={() => setPicker(null)}>Cancel</button>
            <button className="btn primary" disabled={!pickId} onClick={() => { const id = pickId; setPicker(null); startShare(withAudio, id) }}>Share</button>
          </div>
        </div></div>}
      <button className={'rbtn' + (sharing ? ' on' : '')} onClick={share} aria-label="Share screen" title="Share screen"><Icon n="screen" /></button>
      <button className={'rbtn' + (recording ? ' rec' : '')} disabled={saving || (!!recBy && recBy !== me.id)} onClick={toggleRec} aria-label={recording ? 'Stop recording' : 'Record'} title={recBy && recBy !== me.id ? `${recName} is recording` : recording ? 'Stop recording' : 'Record'}><Icon n={recording ? 'stop' : 'record'} /></button>
      <button className={'rbtn' + (side === 'chat' ? ' on' : '')} onClick={() => openSide('chat')} aria-label="Chat" title="Chat"><Icon n="chat" />{unread > 0 && <em>{unread}</em>}</button>
      <button className={'rbtn' + (side === 'people' ? ' on' : '')} onClick={() => openSide('people')} aria-label="People" title="People"><Icon n="users" /></button>
      {isCallRoom && <button className="rbtn" onClick={() => { setSide('people'); setAdding(true) }} aria-label="Add people" title="Add people"><Icon n="userplus" /></button>}
      <button className="rbtn end" onClick={leave} disabled={saving} aria-label="Leave" title="Leave"><Icon n="hangup" /></button>
    </div>
    {saving && <div className="room-saving">Saving the recording…</div>}
  </div>
}
