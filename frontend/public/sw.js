// SPR Workspace service worker: app shell works offline-fast; API calls always go to the network.
const V = 'sprws-v2'
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(V).then(c => c.addAll(['/', '/icon-192.png']))) })
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())))
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url)
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname === '/sso.html') return
  if (e.request.mode === 'navigate') { e.respondWith(fetch(e.request).catch(() => caches.match('/'))); return }
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); caches.open(V).then(x => x.put(e.request, c)) } return r })))
})

// ---- Web Push: a ringing call (Accept / Decline) and message alerts (inline Reply), even when the app is closed
const token = () => new Promise(res => { try { const o = indexedDB.open('spr', 1); o.onupgradeneeded = () => o.result.createObjectStore('kv'); o.onsuccess = () => { const g = o.result.transaction('kv').objectStore('kv').get('token'); g.onsuccess = () => res(g.result || ''); g.onerror = () => res('') }; o.onerror = () => res('') } catch { res('') } })
self.addEventListener('push', e => {
  let d = {}; try { d = e.data.json() } catch { return }
  e.waitUntil((async () => {
    const cl = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    if (cl.some(c => c.visibilityState === 'visible' && c.focused)) return          // the open app rings / dings by itself
    const base = { body: d.body, tag: d.tag, renotify: true, icon: '/icon-192.png', badge: '/icon-192.png', data: d, timestamp: Date.now() }
    if (d.type === 'call') return self.registration.showNotification(d.title, { ...base, requireInteraction: true, silent: false, vibrate: [700, 300, 700, 300, 700, 300, 700, 300, 700, 300, 700],
      actions: [{ action: 'accept', title: 'Accept' }, { action: 'decline', title: 'Decline' }] })
    return self.registration.showNotification(d.title || 'SPR Workspace', { ...base, vibrate: [200, 100, 200],
      actions: d.chat_id ? [{ action: 'reply', type: 'text', title: 'Reply', placeholder: 'Type a reply' }] : [] })
  })())
})
self.addEventListener('notificationclick', e => {
  const d = e.notification.data || {}; e.notification.close()
  if (e.action === 'decline') return
  if (e.action === 'reply' && e.reply && d.chat_id) {
    e.waitUntil((async () => { const t = await token(); if (t) await fetch(`/api/chats/${d.chat_id}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: JSON.stringify({ body: e.reply }) }).catch(() => {}) })())
    return
  }
  const url = d.type === 'call' ? (d.url || '/').split('?')[0] + '?join=1' + (d.audio ? '&audio=1' : '') : (d.url || '/')
  e.waitUntil((async () => {
    const cl = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const c of cl) { if ('focus' in c) { await c.focus(); if ('navigate' in c) { try { await c.navigate(url) } catch { /* cross-origin */ } } return } }
    await self.clients.openWindow(url)
  })())
})
