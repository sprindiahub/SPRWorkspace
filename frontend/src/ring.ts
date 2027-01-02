// Ringtone and alert sounds made with WebAudio (no audio files to download), plus vibration on phones.
let ctx: AudioContext | null = null, timer: any = null, vib: any = null
export const unlockAudio = () => {
  try { ctx = ctx || new (window.AudioContext || (window as any).webkitAudioContext)(); if (ctx.state === 'suspended') ctx.resume() } catch { /* no audio */ }
}
;['click', 'keydown', 'touchstart', 'pointerdown'].forEach(ev => window.addEventListener(ev, unlockAudio, { passive: true }))

export const RINGTONES: Record<string, { label: string; f: number[]; w: OscillatorType; at: number[] }> = {
  classic: { label: 'Classic', f: [440, 480], w: 'sine', at: [0, 1.0] },
  chime: { label: 'Chime', f: [660, 880], w: 'triangle', at: [0, 0.35, 0.7] },
  digital: { label: 'Digital', f: [1000], w: 'square', at: [0, 0.25, 0.5, 0.75] },
  soft: { label: 'Soft', f: [392, 523], w: 'sine', at: [0, 0.8] },
}
export const getRingtone = () => { const k = localStorage.getItem('spr_ringtone') || 'classic'; return RINGTONES[k] ? k : 'classic' }
export const msgSoundOn = () => localStorage.getItem('spr_msgsound') !== '0'
const tone = (freqs: number[], at: number, len: number, vol = 0.22, wave: OscillatorType = 'sine') => {
  if (!ctx) return
  const g = ctx.createGain(); g.connect(ctx.destination)
  g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(vol, at + 0.03); g.gain.setValueAtTime(vol, at + len - 0.05); g.gain.exponentialRampToValueAtTime(0.0001, at + len)
  freqs.forEach(f => { const o = ctx!.createOscillator(); o.type = wave; o.frequency.value = f; o.connect(g); o.start(at); o.stop(at + len + 0.02) })
}
export const startRing = () => {
  stopRing(); unlockAudio()
  const play = () => { if (!ctx) return; const t = ctx.currentTime + 0.02, k = RINGTONES[getRingtone()]; k.at.forEach(o => tone(k.f, t + o, k.w === 'square' ? 0.18 : 0.6, k.w === 'square' ? 0.08 : 0.22, k.w)) }
  play(); timer = setInterval(play, 3000)
  const v = () => { try { if ((navigator as any).userActivation?.hasBeenActive !== false) navigator.vibrate?.([700, 300, 700]) } catch { /* unsupported */ } }
  v(); vib = setInterval(v, 3000)
}
export const stopRing = () => { clearInterval(timer); clearInterval(vib); timer = vib = null; try { if ((navigator as any).userActivation?.hasBeenActive !== false) navigator.vibrate?.(0) } catch { /* unsupported */ } }
export const previewRing = () => { stopRing(); unlockAudio(); if (!ctx) return; const t = ctx.currentTime + 0.02, k = RINGTONES[getRingtone()]; k.at.forEach(o => tone(k.f, t + o, k.w === 'square' ? 0.18 : 0.6, k.w === 'square' ? 0.08 : 0.22, k.w)) }
export const ding = () => { if (!msgSoundOn()) return; unlockAudio(); if (ctx) { const t = ctx.currentTime + 0.01; tone([880], t, 0.14, 0.12); tone([1175], t + 0.12, 0.2, 0.12) } }
