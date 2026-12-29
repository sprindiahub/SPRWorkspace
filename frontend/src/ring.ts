// Ringtone and alert sounds made with WebAudio (no audio files to download), plus vibration on phones.
let ctx: AudioContext | null = null, timer: any = null, vib: any = null
export const unlockAudio = () => {
  try { ctx = ctx || new (window.AudioContext || (window as any).webkitAudioContext)(); if (ctx.state === 'suspended') ctx.resume() } catch { /* no audio */ }
}
;['click', 'keydown', 'touchstart', 'pointerdown'].forEach(ev => window.addEventListener(ev, unlockAudio, { passive: true }))

const tone = (freqs: number[], at: number, len: number, vol = 0.22) => {
  if (!ctx) return
  const g = ctx.createGain(); g.connect(ctx.destination)
  g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(vol, at + 0.03); g.gain.setValueAtTime(vol, at + len - 0.05); g.gain.exponentialRampToValueAtTime(0.0001, at + len)
  freqs.forEach(f => { const o = ctx!.createOscillator(); o.type = 'sine'; o.frequency.value = f; o.connect(g); o.start(at); o.stop(at + len + 0.02) })
}
export const startRing = () => {
  stopRing(); unlockAudio()
  const play = () => { if (!ctx) return; const t = ctx.currentTime + 0.02; tone([440, 480], t, 0.8); tone([440, 480], t + 1.0, 0.8) }
  play(); timer = setInterval(play, 3000)
  const v = () => { try { navigator.vibrate?.([700, 300, 700]) } catch { /* unsupported */ } }
  v(); vib = setInterval(v, 3000)
}
export const stopRing = () => { clearInterval(timer); clearInterval(vib); timer = vib = null; try { navigator.vibrate?.(0) } catch { /* unsupported */ } }
export const ding = () => { unlockAudio(); if (ctx) { const t = ctx.currentTime + 0.01; tone([880], t, 0.14, 0.12); tone([1175], t + 0.12, 0.2, 0.12) } }
