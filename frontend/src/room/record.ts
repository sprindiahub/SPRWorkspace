// The picture that goes into a recording: who is in the call, whose camera and microphone are on, and the shared screen.
// It is drawn from the list of people, not copied from the page, so it stays the same when the window is small, minimised or full screen.
import { photoOf } from '../ui'
import type { TileData } from './parts'

export type Scene = { title: string; tiles: TileData[]; talking: Set<string>; seconds: number }
const W = 1920, H = 1080, BAR = 72, PAD = 16, F = 'Poppins, "Segoe UI", sans-serif'
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map(x => x[0]).join('').toUpperCase()
const clock = (s: number) => [s >= 3600 ? Math.floor(s / 3600) : -1, Math.floor(s / 60) % 60, s % 60].filter(x => x >= 0).map(x => String(x).padStart(2, '0')).join(':')

export function recorderView() {
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H
  const g = cv.getContext('2d')!, vids = new Map<string, HTMLVideoElement>(), pics = new Map<string, HTMLImageElement>()
  const pic = (src: string) => { let i = pics.get(src); if (!i) { i = new Image(); i.src = src; pics.set(src, i) } return i.complete && i.naturalWidth ? i : null }
  const box = (x: number, y: number, w: number, h: number, r: number) => { g.beginPath(); g.roundRect(x, y, w, h, r) }
  const fit = (t: string, w: number) => { if (g.measureText(t).width <= w) return t; while (t && g.measureText(t + '…').width > w) t = t.slice(0, -1); return t + '…' }
  const picture = (v: HTMLVideoElement | undefined) => v && v.readyState >= 2 && v.videoWidth ? v : null
  const put = (v: HTMLVideoElement, x: number, y: number, w: number, h: number, whole: boolean) => {
    const k = (whole ? Math.min : Math.max)(w / v.videoWidth, h / v.videoHeight), dw = v.videoWidth * k, dh = v.videoHeight * k
    g.drawImage(v, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh)
  }
  const mark = (kind: 'mic' | 'cam', on: boolean, x: number, y: number, s: number) => {   // s = size of the sign
    g.save(); g.translate(x, y); g.scale(s / 24, s / 24); g.lineWidth = 2; g.lineCap = 'round'; g.strokeStyle = g.fillStyle = on ? '#fff' : '#ff9a93'
    if (kind === 'mic') { g.beginPath(); g.roundRect(9, 2, 6, 12, 3); g.fill(); g.beginPath(); g.arc(12, 11, 7, 0, Math.PI); g.moveTo(12, 18); g.lineTo(12, 22); g.stroke() }
    else { g.beginPath(); g.roundRect(1, 6, 14, 12, 2.5); g.fill(); g.beginPath(); g.moveTo(17, 11); g.lineTo(23, 7); g.lineTo(23, 17); g.lineTo(17, 13); g.fill() }
    if (!on) { g.strokeStyle = '#25091a'; g.lineWidth = 5; g.beginPath(); g.moveTo(3, 2); g.lineTo(21, 22); g.stroke(); g.strokeStyle = '#ff9a93'; g.lineWidth = 2.2; g.stroke() }
    g.restore()
  }
  const person = (t: TileData, x: number, y: number, w: number, h: number, talking: boolean, sharing: boolean) => {
    const v = !sharing && t.on ? picture(vids.get(t.key)) : null, small = h < 260
    g.save(); box(x, y, w, h, 12); g.clip(); g.fillStyle = '#3b1029'; g.fillRect(x, y, w, h)
    if (v) put(v, x, y, w, h, false)
    else {
      const r = Math.min(w, h) * (small ? .22 : .2), cx = x + w / 2, cy = y + h * (small ? .36 : .42), ph = t.id != null ? photoOf(t.id) : '', im = ph ? pic(ph) : null
      g.save(); g.beginPath(); g.arc(cx, cy, r, 0, 7); g.clip(); g.fillStyle = t.color || '#f3dfb0'; g.fillRect(cx - r, cy - r, r * 2, r * 2)
      if (im) { const k = Math.max(r * 2 / im.naturalWidth, r * 2 / im.naturalHeight); g.drawImage(im, cx - im.naturalWidth * k / 2, cy - im.naturalHeight * k / 2, im.naturalWidth * k, im.naturalHeight * k) }
      else { g.fillStyle = '#4d0e38'; g.font = `600 ${Math.round(r * .8)}px ${F}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(initials(t.name), cx, cy + r * .05) }
      g.restore()
      if (h > 150) { g.fillStyle = '#e3c9d6'; g.font = `${small ? 17 : 24}px ${F}`; g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText(sharing ? 'Sharing screen' : t.on ? 'Connecting video…' : 'Camera off', cx, cy + r + (small ? 7 : 16)) }
    }
    const cam = !t.screen   // one picture is sent per person: while sharing, the camera sign would mislead
    const fs = small ? 18 : 25, ph = Math.round(fs * 1.75), ic = Math.round(fs * 1.1)
    g.font = `500 ${fs}px ${F}`; g.textAlign = 'left'; g.textBaseline = 'middle'
    const nm = fit(t.name + (t.screen && !sharing ? ', sharing' : ''), w - ic * 2 - 52), sg = cam ? ic + 8 : 0, pw = g.measureText(nm).width + ic + sg + 28, py = y + h - ph - 8
    g.fillStyle = 'rgba(20,5,13,.84)'; box(x + 8, py, pw, ph, 7); g.fill()
    mark('mic', !t.muted, x + 16, py + (ph - ic) / 2, ic); if (cam) mark('cam', t.on, x + 22 + ic, py + (ph - ic) / 2, ic)
    g.fillStyle = '#fff'; g.font = `500 ${fs}px ${F}`; g.fillText(nm, x + 22 + ic + sg, py + ph / 2 + 1)
    g.restore()
    if (talking && !t.muted) { g.strokeStyle = '#d8b25a'; g.lineWidth = 5; box(x + 2.5, y + 2.5, w - 5, h - 5, 10); g.stroke() }
  }

  const draw = (s: Scene) => {
    for (const t of s.tiles) {   // one player per person, kept outside the page
      let v = vids.get(t.key)
      if (!t.stream) { if (v) v.srcObject = null; continue }
      if (!v) { v = document.createElement('video'); v.muted = true; v.playsInline = true; v.autoplay = true; vids.set(t.key, v) }
      if (v.srcObject !== t.stream) v.srcObject = t.stream
      if (v.paused) v.play().catch(() => {})
    }
    for (const [k, v] of vids) if (!s.tiles.some(t => t.key === k)) { v.srcObject = null; vids.delete(k) }

    g.fillStyle = '#1b0813'; g.fillRect(0, 0, W, H); g.fillStyle = '#4d0e38'; g.fillRect(0, 0, W, BAR)
    const lg = pic('/spr_logo_white.png'); if (lg) g.drawImage(lg, PAD, 8, BAR - 16, BAR - 16)
    const n = s.tiles.length, people = `${n} ${n === 1 ? 'person' : 'people'} in the call`
    g.textBaseline = 'middle'; g.textAlign = 'right'; g.font = `500 25px ${F}`; g.fillStyle = '#fff'; g.fillText(clock(s.seconds), W - 24, BAR / 2)
    const cw = g.measureText('00:00:00').width; g.fillStyle = '#ff6b61'; g.beginPath(); g.arc(W - 40 - cw, BAR / 2, 9, 0, 7); g.fill()
    g.fillStyle = '#f0dca6'; g.fillText(people, W - 76 - cw, BAR / 2); const rw = g.measureText(people).width + cw + 120
    g.textAlign = 'left'; g.fillStyle = '#fff'; g.font = `600 29px ${F}`; g.fillText(fit(s.title, W - rw - 100), BAR + 18, BAR / 2)

    const top = BAR + PAD, ah = H - top - PAD, shown = s.tiles.find(t => t.screen && t.on && !t.local) || s.tiles.find(t => t.screen && t.on)
    if (shown) {
      const sw = 320, mw = W - sw - PAD * 3, v = picture(vids.get(shown.key)), max = 7, l = n > max ? s.tiles.slice(0, max - 1) : s.tiles, rows = n > max ? max : n
      g.save(); box(PAD, top, mw, ah, 12); g.clip(); g.fillStyle = '#0d0309'; g.fillRect(PAD, top, mw, ah)
      if (v) put(v, PAD, top, mw, ah, true)
      g.restore()
      g.font = `500 22px ${F}`; const tx = `${shown.name} is sharing their screen`, tw = g.measureText(tx).width
      g.fillStyle = 'rgba(20,5,13,.84)'; box(PAD + 10, top + 10, tw + 28, 40, 8); g.fill(); g.fillStyle = '#fff'; g.fillText(tx, PAD + 24, top + 31)
      const th = Math.min(sw * 9 / 16, (ah - (rows - 1) * 10) / rows), x = W - PAD - sw
      l.forEach((t, i) => person(t, x, top + i * (th + 10), sw, th, s.talking.has(t.key), t.screen))
      if (n > max) { const y = top + l.length * (th + 10); g.fillStyle = '#3b1029'; box(x, y, sw, th, 12); g.fill(); g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = `600 26px ${F}`; g.fillText(`and ${n - l.length} more`, x + sw / 2, y + th / 2); g.textAlign = 'left' }
      return
    }
    const cols = n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : n <= 16 ? 4 : 5, rows = Math.ceil(n / cols), gap = 12
    const tw = Math.min((W - PAD * 2 - gap * (cols - 1)) / cols, ((ah - gap * (rows - 1)) / rows) * 16 / 9), th = tw * 9 / 16, oy = top + (ah - rows * th - gap * (rows - 1)) / 2
    s.tiles.forEach((t, i) => {
      const r = Math.floor(i / cols), inRow = r === rows - 1 ? n - r * cols : cols, ox = (W - inRow * tw - (inRow - 1) * gap) / 2
      person(t, ox + (i % cols) * (tw + gap), oy + r * (th + gap), tw, th, s.talking.has(t.key), false)
    })
  }
  return { cv, draw, close: () => { vids.forEach(v => { v.srcObject = null }); vids.clear() } }
}
