/* Aether Web Push 서비스워커 — push 수신 시 알림, 클릭 시 앱 포커스/해당 세션 이동. */
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    /* 비-JSON 페이로드 무시 */
  }
  const title = data.title || 'Aether'
  event.waitUntil(
    (async () => {
      // 앱이 이미 포커스/표시 상태면 알림 생략(화면에 이미 보임 → 중복·방해 방지).
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      if (wins.some((c) => c.focused || c.visibilityState === 'visible')) return
      const opts = {
        body: data.body || '',
        tag: data.tag || 'aether',
        renotify: true,
        data,
        icon: '/icon-192.png',
        badge: '/favicon-32.png',
      }
      await self.registration.showNotification(title, opts)
    })(),
  )
})

self.addEventListener('notificationclick', (event) => {
  const data = event.notification.data || {}
  event.notification.close()
  event.waitUntil(
    (async () => {
      // 화면 이동은 roomId 우선, 없으면 sessionId. seq가 있으면 그 카드로 바로 이동한다.
      const roomId = data.roomId || data.sessionId
      const seq = typeof data.seq === 'number' && Number.isFinite(data.seq) && data.seq > 0 ? data.seq : undefined
      if (roomId) {
        try {
          const cache = await caches.open('aether-deeplink')
          await cache.put('/pending-session', new Response(JSON.stringify({ sessionId: roomId, ...(seq != null ? { seq } : {}), ts: Date.now() })))
        } catch {
          /* Cache 실패 — postMessage/openWindow 경로만으로 동작 */
        }
      }
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const c of wins) {
        if ('focus' in c) {
          await c.focus()
          if (roomId) c.postMessage({ type: 'aether:open-session', sessionId: roomId, ...(seq != null ? { seq } : {}) })
          return
        }
      }
      // 열린 창이 없으면 새로 열기 — ?s=<id>&seq=<n>으로 시작해 해당 카드까지 바로 이동한다.
      if (self.clients.openWindow) {
        const url = roomId
          ? '/?s=' + encodeURIComponent(roomId) + (seq != null ? '&seq=' + encodeURIComponent(String(seq)) : '')
          : '/'
        return self.clients.openWindow(url)
      }
    })(),
  )
})
