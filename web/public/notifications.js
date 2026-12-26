// Shows what the server tells while Folio is closed. The build adds this file to the
// service worker. The message is a PushMessage of internal/server/wire.go.
self.addEventListener('push', (event) => {
  const { title, text, path } = event.data.json()
  // A newer answer takes the place of the last one of its chat, and is heard again.
  const options = { body: text, tag: path, renotify: true, data: path, icon: '/icon-192.png' }
  event.waitUntil(self.registration.showNotification(title, options))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(open(event.notification.data))
})

async function open(path) {
  const pages = await self.clients.matchAll({ type: 'window' })
  // Not the frames inside a note.
  const page = pages.find((client) => client.frameType === 'top-level')
  if (!page) return self.clients.openWindow(path)
  // Folio goes there itself, because loading it again could lose what is being written.
  page.postMessage({ open: path })
  await page.focus()
}
