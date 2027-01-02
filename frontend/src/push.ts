import { api, auth } from './api'

// Background alerts for phones and browsers: calls ring and messages pop up even when the app is closed.
const b64 = (s: string) => { const p = '='.repeat((4 - s.length % 4) % 4), r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(r, c => c.charCodeAt(0)) }
const ab = (k: ArrayBuffer | null) => k ? btoa(String.fromCharCode(...new Uint8Array(k))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : ''

export function saveToken() {   // the service worker cannot read localStorage, so it keeps its own copy for the inline Reply action
  const o = indexedDB.open('spr', 1); o.onupgradeneeded = () => o.result.createObjectStore('kv')
  o.onsuccess = () => { const t = o.result.transaction('kv', 'readwrite'); t.objectStore('kv').put(auth.token() || '', 'token'); t.oncomplete = () => o.result.close() }
}

export async function enablePush(ask = false): Promise<'on' | 'off' | 'denied' | 'unsupported'> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported'
  try {
    saveToken()
    if (Notification.permission === 'denied') return 'denied'
    if (Notification.permission === 'default') { if (!ask) return 'off'; if (await Notification.requestPermission() !== 'granted') return 'denied' }
    const reg = await navigator.serviceWorker.ready
    let sub = await reg.pushManager.getSubscription()
    if (!sub) { const { key } = await api.get<{ key: string }>('/push/key'); sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) }) }
    await api.post('/push/subscribe', { endpoint: sub.endpoint, p256dh: ab(sub.getKey('p256dh')), auth: ab(sub.getKey('auth')) })
    return 'on'
  } catch { return 'off' }
}
