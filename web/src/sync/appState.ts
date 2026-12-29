import { changeState, getState, type KeptState, type StateChange } from '../api'
import type { Session } from '../session/session'
import { DeviceItems } from './deviceItems'
import { bringOver } from './earlierState'

// How the owner left the app: open folders, panels, how far a note was read, and the settings.
// It is the same on all devices. This device keeps it too, so that the app opens as it was
// without a connection. Each thing has a key: a name, and for what belongs to a file or folder
// also its ID, such as "theme" or "scroll:<ID>". Its value is JSON.

interface Item {
  value?: unknown
  /** When it was chosen here, as long as the server doesn't know. Without a value it was taken away. */
  at?: number
}

const itemOf = 'folio.state.'
const cursorOf = 'folio.stateCursor.'
// Is there when this device has a state of its own.
const apart = 'folio.stateApart'
const items = new DeviceItems([itemOf, cursorOf, apart])
// As many fit into one request.
const batch = 200
// The server refuses longer ones, and all that comes with them. They stay on this device.
const longest = 64 << 10
// Older than anything that was ever chosen, so that whatever another device has counts.
const longAgo = 0

const text = (value: unknown) => (value === undefined ? undefined : JSON.stringify(value))

function fromText(json?: string | null): unknown {
  try {
    return JSON.parse(json ?? 'null') ?? undefined
  } catch {
    // Damaged, so as good as nothing.
  }
}
function parse(stored: string | null): Item {
  const item = fromText(stored)
  return item && typeof item === 'object' ? item : {}
}
const fits = (value: unknown) => new TextEncoder().encode(text(value)).length <= longest
const read = (key: string) => parse(items.read(itemOf + key))
const put = (key: string, { value, at }: Item) =>
  items.write(itemOf + key, value === undefined && at === undefined ? null : JSON.stringify({ value, at }))

/** What is kept under a key, if anything. It can come from a newer version of the app, so check its shape. */
export const readState = (key: string) => read(key).value

/** The IDs of the files and folders that have something under a name. */
export const stateEntries = (name: string) =>
  items.names(`${itemOf}${name}:`).filter((entry) => readState(`${name}:${entry}`) !== undefined)

const senders = new Set<() => void>()

/** Calls back when there is something to send, until the returned function is called. */
export function whenKept(send: () => void) {
  senders.add(send)
  return () => void senders.delete(send)
}

/** Whether this device is the same as the others. The owner can let it have a state of its own. */
export const stateShared = () => items.read(apart) === null

/** Keeps something for all devices. Without a value, there is nothing under the key any more. */
export function keepState(key: string, value: unknown) {
  if (text(readState(key)) === text(value)) return
  if (!stateShared()) put(key, { value })
  else if (put(key, { value, at: Date.now() })) for (const send of senders) send()
}

/** Lets this device go its own way, or brings it back to what the others have. */
export function shareState(share: boolean) {
  if (!items.write(apart, share ? null : '1') || !share) return
  // As on a new device: what the others have counts.
  for (const vaultId of items.names(cursorOf)) items.write(cursorOf + vaultId, null)
  for (const send of senders) send()
}

/** Who changed something: another device, or another tab of this browser. */
export type Elsewhere = 'device' | 'tab'
const watchers = new Set<(key: string, by: Elsewhere) => void>()
const tell = (key: string, by: Elsewhere) => {
  for (const heard of watchers) heard(key, by)
}

function hearTab({ key, oldValue, newValue }: StorageEvent) {
  if (!key?.startsWith(itemOf)) return
  const [before, now] = [parse(oldValue), parse(newValue)]
  if (text(before.value) === text(now.value)) return
  // What waits for the server was chosen in that tab. It heard of anything else from there.
  tell(key.slice(itemOf.length), now.at === undefined && stateShared() ? 'device' : 'tab')
}

/** Calls back for each key that was changed elsewhere, until the returned function is called. */
export function watchState(heard: (key: string, by: Elsewhere) => void) {
  if (!watchers.size) window.addEventListener('storage', hearTab)
  watchers.add(heard)
  return () => {
    watchers.delete(heard)
    if (!watchers.size) window.removeEventListener('storage', hearTab)
  }
}

/** Says where it is from now on: a browser that isn't trusted has it in memory only. */
export function openState({ trusted, ...session }: Session) {
  items.open(trusted)
  bringOver(session, (key, value) => {
    if (value !== undefined && read(key).value === undefined) put(key, { value, at: longAgo })
  })
}

/** Forgets all of it on this device. What still comes from this page is not stored any more. */
export function clearState() {
  items.open(false)
  items.clear()
}

/** Forgets what belongs to files that are gone for good. The server does the same. */
export function forgetState(entries: string[]) {
  const gone = new Set(entries)
  for (const key of items.names(itemOf))
    if (gone.has(key.slice(key.indexOf(':') + 1))) items.write(itemOf + key, null)
}

const waiting = () =>
  items.names(itemOf).flatMap((key) => {
    const { value, at } = read(key)
    return at === undefined || !fits(value) ? [] : [{ key, value, at }]
  })

/** Whether something here has to go to the server. */
export const stateWaits = () => stateShared() && waiting().length > 0

function changeOf({ key, value, at }: ReturnType<typeof waiting>[number]): StateChange {
  const [name, entry] = key.split(':')
  return { name, entry, value: text(value), age: Math.max(0, Date.now() - at) }
}

async function send(signal: AbortSignal) {
  const all = waiting()
  for (let i = 0; i < all.length; i += batch) {
    const some = all.slice(i, i + batch)
    await changeState(some.map(changeOf), signal)
    // What was chosen again meanwhile goes on waiting.
    for (const { key, value, at } of some) if (read(key).at === at) put(key, { value })
  }
}

// Takes over what the server has. What was chosen here since then stays, and is sent next.
function take(state: KeptState[], first: boolean) {
  const news = new Map(state.map(({ name, entry, value }) => [entry ? `${name}:${entry}` : name, value]))
  // After a backup was restored, the server can have lost what this device still has.
  if (first)
    for (const key of items.names(itemOf))
      if (!news.has(key) && read(key).at === undefined) put(key, { ...read(key), at: longAgo })
  let kept = true
  const changed: string[] = []
  for (const [key, sent] of news) {
    const own = read(key)
    if (own.at !== undefined || text(own.value) === sent) continue
    if (!put(key, { value: fromText(sent) })) kept = false
    else changed.push(key)
  }
  for (const key of changed) tell(key, 'device')
  return kept
}

async function exchange(vaultId: string, signal: AbortSignal) {
  if (!stateShared()) return
  // First, because the server knows which choice is the latest.
  await send(signal)
  const before = items.read(cursorOf + vaultId) ?? undefined
  const { state, cursor } = await getState(before, signal)
  const first = !before || cursor < Number(before)
  // Without room on the device, the same is asked for again.
  if (take(state, first)) items.write(cursorOf + vaultId, String(cursor))
  if (first) await send(signal)
}

let last: Promise<void> = Promise.resolve()

/** Brings this device and the server together, one time after the other. */
export function exchangeState(vaultId: string, signal: AbortSignal) {
  const next = last.then(() => exchange(vaultId, signal))
  last = next.catch(() => {})
  return next
}

// Longer than a good connection needs. The app also starts without it.
const patience = 2500

/** Gets what other devices chose, for an app that is about to open. */
export async function latestState({ vaultId }: Session) {
  await exchangeState(vaultId, AbortSignal.timeout(patience)).catch(() => {})
}
