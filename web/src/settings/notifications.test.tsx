// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { addPush, removePush } from '../api'
import { render } from '../assistant/testingDom'
import { renewNotifications } from './notifications'
import { NotificationSettings } from './NotificationSettings'

vi.mock('../api', () => ({
  addPush: vi.fn(async () => {}),
  getPushKey: vi.fn(async () => ({ key: 'server' })),
  removePush: vi.fn(async () => {}),
}))

const device = { endpoint: 'https://push.example/a', key: 'k', secret: 's' }
/** A browser with a service worker, where the owner answers the question like this. */
function browser(answer: NotificationPermission) {
  let there: object | null = null
  const subscription = {
    toJSON: () => ({ endpoint: device.endpoint, keys: { p256dh: device.key, auth: device.secret } }),
    unsubscribe: vi.fn(async () => (there = null)),
  }
  const pushManager = {
    getSubscription: async () => there,
    subscribe: vi.fn(async () => (there = subscription)),
  }
  const notification = {
    permission: 'default',
    requestPermission: async () => (notification.permission = answer),
  }
  vi.stubGlobal('Notification', notification)
  const worker = { pushManager } as unknown as ServiceWorkerRegistration
  vi.stubGlobal('navigator', {
    serviceWorker: { getRegistration: async () => worker, ready: Promise.resolve(worker) },
  })
  return { pushManager, subscription, worker }
}
beforeEach(() => {
  vi.mocked(addPush).mockClear()
  vi.mocked(removePush).mockClear()
})
afterEach(() => vi.unstubAllGlobals())

async function open() {
  const { host: page } = await render(<NotificationSettings />)
  const field = () => page.querySelector('input')
  return { page, field, toggle: () => act(async () => field()!.click()) }
}

it('turns the notifications of this device on and off', async () => {
  const { pushManager, subscription, worker } = browser('granted')
  await renewNotifications(worker)
  expect(addPush).not.toHaveBeenCalled()
  const { field, toggle } = await open()
  expect(field()!.checked).toBe(false)
  await toggle()
  expect(field()!.checked).toBe(true)
  expect(pushManager.subscribe).toHaveBeenCalledWith({
    userVisibleOnly: true,
    applicationServerKey: 'server',
  })
  expect(addPush).toHaveBeenCalledExactlyOnceWith(device)
  // With each start of the app, the server gets the address again.
  await renewNotifications(worker)
  expect(addPush).toHaveBeenCalledTimes(2)
  await toggle()
  expect(field()!.checked).toBe(false)
  expect(removePush).toHaveBeenCalledOnce()
  expect(subscription.unsubscribe).toHaveBeenCalledOnce()
})

it('stays off when the server does not know of it', async () => {
  const { subscription } = browser('granted')
  vi.mocked(addPush).mockRejectedValueOnce(new Error('Offline.'))
  const { page, field, toggle } = await open()
  await toggle()
  expect(field()!.checked).toBe(false)
  expect(page.querySelector('[role=alert]')!.textContent).toBe('Offline.')
  expect(subscription.unsubscribe).toHaveBeenCalledOnce()
})

it('says why it does not work', async () => {
  const { pushManager } = browser('granted')
  pushManager.getSubscription = async () => {
    throw new Error('No push service.')
  }
  const { page, field, toggle } = await open()
  await toggle()
  expect(field()!.checked).toBe(false)
  expect(page.querySelector('[role=alert]')!.textContent).toBe('No push service.')
})

it('says what the owner has to do first', async () => {
  browser('denied')
  const { page, field, toggle } = await open()
  await toggle()
  expect(field()!.disabled).toBe(true)
  expect(page.textContent).toContain('Your browser blocks notifications')
  vi.unstubAllGlobals()
  // Safari on an iPhone, before Folio is on the Home Screen.
  vi.stubGlobal('navigator', { standalone: false, serviceWorker: { getRegistration: async () => ({}) } })
  expect((await open()).page.textContent).toContain('Add Folio to the Home Screen')
})

it('shows nothing where notifications are not possible', async () => {
  vi.stubGlobal('navigator', {})
  expect((await open()).page.textContent).toBe('')
})

/** The part of the service worker, with these pages open. */
async function serviceWorker(pages: object[]) {
  const showNotification = vi.fn()
  const openWindow = vi.fn()
  vi.stubGlobal('registration', { showNotification })
  vi.stubGlobal('clients', { matchAll: async () => pages, openWindow })
  // @ts-expect-error It has no types, because it runs as it is.
  await import('../../public/notifications.js')
  const fire = async (type: string, fields: object) => {
    let done: unknown
    self.dispatchEvent(
      Object.assign(new Event(type), fields, { waitUntil: (work: unknown) => (done = work) }),
    )
    await done
  }
  return { showNotification, openWindow, fire }
}

it('shows a message and opens its page', async () => {
  const message = { title: 'Plan', text: 'Done.', path: '/n/plan' }
  const closed = await serviceWorker([])
  await closed.fire('push', { data: { json: () => message } })
  expect(closed.showNotification).toHaveBeenCalledWith(
    'Plan',
    expect.objectContaining({ body: 'Done.', tag: '/n/plan', data: '/n/plan' }),
  )
  const notification = { data: '/n/plan', close: vi.fn() }
  await closed.fire('notificationclick', { notification })
  expect(notification.close).toHaveBeenCalled()
  expect(closed.openWindow).toHaveBeenCalledWith('/n/plan')

  const frame = { frameType: 'nested', postMessage: vi.fn(), focus: vi.fn() }
  const page = { frameType: 'top-level', postMessage: vi.fn(), focus: vi.fn() }
  const opened = await serviceWorker([frame, page])
  await opened.fire('notificationclick', { notification })
  expect(opened.openWindow).not.toHaveBeenCalled()
  expect(page.postMessage).toHaveBeenCalledWith({ open: '/n/plan' })
  expect(page.focus).toHaveBeenCalled()
  expect(frame.focus).not.toHaveBeenCalled()
})
