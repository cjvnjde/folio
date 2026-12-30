import { changeFolds, getFolds, type Fold, type KeptFold } from '../api'
import { DeviceItems } from './deviceItems'

// What the owner collapsed in notes. That is no part of the Markdown. This device keeps it for
// all notes, so that a note opens as it was, also without a connection, and shares it with the
// other devices. A section goes by its key, see editor/folding/sections.ts.

/** The sections of a note that show other than their Markdown says: here, and on the server. */
interface Known {
  turned: Set<string>
  sent: Set<string>
}

const foldsOf = 'folio.folds.'
const cursorOf = 'folio.foldCursor.'
const items = new DeviceItems([foldsOf, cursorOf])
// Sections that a note doesn't have any more stay until it has this many newer ones.
const most = 500
// As many fit into one request.
const batch = 1000

/** Says where they are from now on: a browser that isn't trusted has them in memory only. */
export const openFolds = (trusted: boolean) => items.open(trusted)
/** Forgets all of them on this device. */
export const clearFolds = () => {
  items.open(false)
  items.clear()
}
/** Forgets those of notes that are gone for good. The server does the same. */
export function forgetFolds(entries: string[]) {
  for (const entry of entries) items.write(foldsOf + entry, null)
}

const strings = (value: unknown) =>
  new Set(Array.isArray(value) ? value.filter((one) => typeof one === 'string') : [])

function known(entry: string): Known {
  let value: unknown
  try {
    value = JSON.parse(items.read(foldsOf + entry) ?? 'null')
  } catch {
    // Damaged, so as good as nothing.
  }
  // An older version of the app had only a list, and shared it with nobody.
  if (Array.isArray(value)) return { turned: strings(value), sent: new Set() }
  const { turned, sent } = (value ?? {}) as Record<keyof Known, unknown>
  return { turned: strings(turned), sent: strings(sent) }
}

function put(entry: string, { turned, sent }: Known) {
  const empty = !turned.size && !sent.size
  const text = JSON.stringify({ turned: [...turned].slice(-most), sent: [...sent] })
  return items.write(foldsOf + entry, empty ? null : text)
}

const byEntry = (folds: KeptFold[]) => {
  const entries = new Map<string, KeptFold[]>()
  for (const one of folds) entries.set(one.entry, [...(entries.get(one.entry) ?? []), one])
  return entries
}

/** The sections that are in only one of both. */
const differing = (a: Set<string>, b: Set<string>) =>
  [...new Set([...a, ...b])].filter((section) => a.has(section) !== b.has(section))

function turn(sections: Set<string>, section: string, turned: boolean) {
  if (turned) sections.add(section)
  else sections.delete(section)
}

/** The sections of a note that show other than their Markdown says. */
export const readFolds = (entry: string): ReadonlySet<string> => known(entry).turned

// Whether something can wait for the server. At first nobody knows.
let waits = true
export const foldsWait = () => waits
const senders = new Set<() => void>()

/** Calls back when there is something to send, until the returned function is called. */
export function whenFolded(send: () => void) {
  senders.add(send)
  return () => void senders.delete(send)
}

const watchers = new Set<(entry: string) => void>()

/**
 * Calls back when something else than the open note changed what is collapsed in it, such as
 * another device, until the returned function is called.
 */
export function watchFolds(entry: string, heard: () => void) {
  const elsewhere = ({ key }: StorageEvent) => {
    if (key === null || key === foldsOf + entry) heard()
  }
  const here = (changed: string) => {
    if (changed === entry) heard()
  }
  watchers.add(here)
  window.addEventListener('storage', elsewhere)
  return () => {
    watchers.delete(here)
    window.removeEventListener('storage', elsewhere)
  }
}

/** Keeps what was changed in an open note. */
export function keepFolds(entry: string, changes: Fold[]) {
  const now = known(entry)
  const news = changes.filter(({ section, turned }) => now.turned.has(section) !== turned)
  if (!news.length) return
  for (const { section, turned } of news) turn(now.turned, section, turned)
  if (!put(entry, now)) return
  waits = true
  for (const send of senders) send()
}

/** Collapses or opens sections of any note. One that is open shows it at once. */
export function changeSections(entry: string, changes: Fold[]) {
  keepFolds(entry, changes)
  for (const heard of watchers) heard(entry)
}

// Takes over what the server has. What was changed here since then stays, and is sent next.
// The first time, the server gets what only this device has.
function take(folds: KeptFold[], first: boolean) {
  const news = byEntry(folds)
  return [...new Set([...news.keys(), ...(first ? items.names(foldsOf) : [])])].every((entry) => {
    const { turned, sent } = known(entry)
    const now = { turned: new Set(turned), sent: first ? new Set<string>() : new Set(sent) }
    const own = (section: string) => turned.has(section) !== (!first && sent.has(section))
    for (const one of news.get(entry) ?? []) {
      turn(now.sent, one.section, one.turned)
      if (!own(one.section)) turn(now.turned, one.section, one.turned)
    }
    if (!put(entry, now)) return false
    if (differing(now.turned, turned).length) for (const heard of watchers) heard(entry)
    return true
  })
}

const waiting = (): KeptFold[] =>
  items.names(foldsOf).flatMap((entry) => {
    const { turned, sent } = known(entry)
    return differing(turned, sent).map((section) => ({ entry, section, turned: turned.has(section) }))
  })

/** The server has these. What was changed again meanwhile goes on waiting. */
function settle(changes: KeptFold[]) {
  for (const [entry, some] of byEntry(changes)) {
    const now = known(entry)
    for (const { section, turned } of some) turn(now.sent, section, turned)
    put(entry, now)
  }
}

/**
 * Brings what is collapsed on this device and on the server together. For a section that was
 * changed on two devices, the change that arrives last counts.
 */
export async function exchangeFolds(vaultId: string, signal: AbortSignal) {
  try {
    const before = items.read(cursorOf + vaultId) ?? undefined
    const { folds, cursor } = await getFolds(before, signal)
    // The server can have an older state, after a backup was restored.
    const first = !before || cursor < Number(before)
    // Without room on the device, the same is asked for again.
    if (take(folds, first)) items.write(cursorOf + vaultId, String(cursor))
    waits = false
    const changes = waiting()
    for (let i = 0; i < changes.length; i += batch) {
      const some = changes.slice(i, i + batch)
      await changeFolds(some, signal)
      settle(some)
    }
  } catch (error) {
    waits = true
    throw error
  }
}
