import { addPush, getPushKey, removePush } from '../api'
import { demo } from '../lib/demo'

/**
 * Whether this browser shows the notifications of the assistant. On an iPhone only an app
 * on the Home Screen can (`install`), and the owner can have forbidden it (`blocked`).
 */
export type Notifications = 'impossible' | 'install' | 'blocked' | 'off' | 'on'

const here = async () => (await navigator.serviceWorker?.getRegistration())?.pushManager

export async function notifications(): Promise<Notifications> {
  // Without HTTPS there is no service worker.
  if (demo || !navigator.serviceWorker) return 'impossible'
  const push = await here()
  if (!push || !('Notification' in window))
    // Only Safari on a touch screen knows this property.
    return 'standalone' in navigator && !navigator.standalone ? 'install' : 'impossible'
  if (Notification.permission === 'denied') return 'blocked'
  // Where this fails, turning them on fails too, and then the owner hears why.
  return (await push.getSubscription().catch(() => null)) ? 'on' : 'off'
}

function keep(subscription: PushSubscription) {
  const { endpoint, keys } = subscription.toJSON()
  return addPush({ endpoint: endpoint!, key: keys!.p256dh, secret: keys!.auth })
}

/** Call it from a click: the browser asks the owner only then. */
export async function turnOnNotifications(): Promise<Notifications> {
  const answer = await Notification.requestPermission()
  if (answer !== 'granted') return answer === 'denied' ? 'blocked' : 'off'
  // Right after the first start, the service worker is still loading.
  const { pushManager: push } = await navigator.serviceWorker.ready
  const { key } = await getPushKey()
  // One from before could belong to another key.
  await (await push.getSubscription())?.unsubscribe()
  const subscription = await push.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  try {
    await keep(subscription)
  } catch (error) {
    await subscription.unsubscribe()
    throw error
  }
  return 'on'
}

export async function turnOffNotifications(): Promise<Notifications> {
  await removePush()
  await (await (await here())?.getSubscription())?.unsubscribe()
  return 'off'
}

/** Tells the server the address of this device again, which a browser changes at times. */
export async function renewNotifications(worker: ServiceWorkerRegistration) {
  const subscription = await worker.pushManager?.getSubscription()
  if (subscription) await keep(subscription)
}
