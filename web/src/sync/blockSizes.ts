import type { BlockPlace, BlockSize, KeptSize } from '../api'
import { startOf } from '../lib/text'
import { readStored, store, storedKeys } from '../lib/storage'

// How large the owner made the pictures, tables and other blocks of notes. That is no part of
// the Markdown. This device keeps the sizes of all notes, so that a note opens with them, also
// without a connection. exchangeSizes.ts shares them with the other devices.

/** A size as this device has it. Its ID stays the same on all devices. */
export interface Kept extends BlockPlace, BlockSize {
  id: string
  /** The server has it. */
  sent?: boolean
  /** The text around the block changed since, and the server doesn't know its new place. */
  moved?: boolean
}
/** One that was taken away here, until the server knows about it. */
interface Gone {
  id: string
  gone: true
}
type Stored = Kept | Gone

const sizesOf = 'folio.previewSizes.'
const cursorOf = 'folio.sizeCursor.'
// Sizes of blocks that nobody finds any more stay until a note has this many newer ones.
const most = 300

// Without "Keep me signed in", nothing stays in the browser and the page has them.
let page: Map<string, string> | undefined
const read = (key: string) => (page ? (page.get(key) ?? null) : readStored(key))
function write(key: string, value: string | null) {
  if (!page) return store(key, value)
  if (value === null) page.delete(key)
  else page.set(key, value)
  return true
}
const kept = () => [sizesOf, cursorOf].flatMap(storedKeys)
/** The notes and files that have sizes on this device. */
const entries = () =>
  (page ? [...page.keys()] : storedKeys(sizesOf)).flatMap((key) =>
    key.startsWith(sizesOf) ? key.slice(sizesOf.length) : [],
  )

/** Says where the sizes are from now on. What was in the other place moves there. */
export function openSizes(trusted: boolean) {
  const before = page
  page = trusted ? undefined : (before ?? new Map())
  if (trusted) for (const [key, value] of before ?? []) store(key, value)
  else
    for (const key of kept()) {
      page!.set(key, readStored(key)!)
      store(key, null)
    }
}

/** Forgets all of them on this device. */
export function clearSizes() {
  page?.clear()
  for (const key of kept()) store(key, null)
}

/** Forgets those of notes and files that are gone for good. The server does the same. */
export function forgetSizes(entries: string[]) {
  for (const entry of entries) write(sizesOf + entry, null)
}

const between = (value: unknown, least: number, most: number) =>
  Number.isInteger(value) && Number(value) >= least && Number(value) <= most
const short = (value: unknown, most: number) => typeof value === 'string' && value.length <= most

// What this browser kept can be older than this version of the app, or damaged. The server is
// as strict as this (internal/server/sizes.go).
function isStored(value: unknown): value is Omit<Kept, 'id'> & { id?: string } {
  if (typeof value !== 'object' || !value) return false
  const one = value as Record<string, unknown>
  const { kind, from, to, width, height, fullWidth, columns, id, file, start, nth } = one
  if (one.gone === true) return short(id, 128)
  return (
    short(kind, 128) &&
    between(from, 0, Infinity) &&
    between(to, Number(from) + 1, Infinity) &&
    between(width, 0, 16384) &&
    between(height, 0, 16384) &&
    (fullWidth === undefined || typeof fullWidth === 'boolean') &&
    (columns === undefined ||
      (Array.isArray(columns) && columns.length <= 256 && columns.every((n) => between(n, 1, 4096)))) &&
    (id === undefined || short(id, 128)) &&
    [file, start].every((text) => text === undefined || short(text, 4096)) &&
    (nth === undefined || between(nth, 0, Infinity))
  )
}

// An older version of the app kept no IDs. Such a one is the same in each tab, and gets
// another one when it goes to the server.
const older = (id: string) => id.includes('@')

/** What this device has for a note or a file: the later ones count, if several are about one block. */
export function readSizes(entry: string): Stored[] {
  let stored: unknown
  try {
    stored = JSON.parse(read(sizesOf + entry) ?? '[]')
  } catch {
    return []
  }
  if (!Array.isArray(stored)) return []
  return stored.filter(isStored).map((one) => ({
    ...one,
    id: one.id ?? `${one.kind}@${one.from}`,
    ...(one.start && { start: startOf(one.start, one.start.length) }),
  }))
}
export const isGone = (one: Stored): one is Gone => 'gone' in one

// Whether something can wait for the server. At first nobody knows.
let waits = true
export const sizesWait = () => waits
const senders = new Set<() => void>()
const isNew = (one: Stored) => isGone(one) || !one.sent || !!one.moved

function put(entry: string, list: Stored[]) {
  const spare = list.filter((one) => !isGone(one)).length - most
  let left = 0
  const text = JSON.stringify(list.filter((one) => isGone(one) || left++ >= spare))
  return write(sizesOf + entry, text === '[]' ? null : text)
}

/** Keeps what was changed here, and tells whether there was room for it. */
export function keepSizes(entry: string, list: Stored[]) {
  if (!put(entry, list)) return false
  if (list.some(isNew)) {
    waits = true
    for (const send of senders) send()
  }
  return true
}

/** Calls back when there is something to send, until the returned function is called. */
export function whenChosen(send: () => void) {
  senders.add(send)
  return () => void senders.delete(send)
}

const watchers = new Set<(entry: string) => void>()

/** Calls back when another tab or device changed the sizes of a note, until the returned function is called. */
export function watchSizes(entry: string, heard: () => void) {
  const elsewhere = ({ key }: StorageEvent) => {
    if (key === null || key === sizesOf + entry) heard()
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

// Changes what is there because of the server. The other tabs hear of it from the browser.
function update(entry: string, change: (list: Stored[]) => Stored[]) {
  const before = readSizes(entry)
  const after = change(before)
  if (JSON.stringify(after) === JSON.stringify(before)) return true
  if (!put(entry, after)) return false
  for (const heard of watchers) heard(entry)
  return true
}

const placeOf = ({ kind, from, to, file, start, nth }: Kept): BlockPlace => ({
  kind,
  from,
  to,
  file,
  start,
  nth,
})
const sizeOf = ({ width, height, fullWidth, columns }: BlockSize): BlockSize => ({
  width,
  height,
  fullWidth,
  columns,
})
const received = ({ id, place, size }: KeptSize): Kept[] =>
  place && size ? [{ id, ...place, ...size, sent: true }] : []

function byEntry(sizes: KeptSize[]) {
  const entries = new Map<string, KeptSize[]>()
  for (const one of sizes) entries.set(one.entry, [...(entries.get(one.entry) ?? []), one])
  return entries
}

/** Takes over what other devices changed. What was chosen here since then stays, and is sent next. */
export function takeSizes(sizes: KeptSize[]) {
  return [...byEntry(sizes)].every(([entry, theirs]) =>
    update(entry, (list) => {
      const news = new Map(theirs.map((one) => [one.id, one]))
      const old: Stored[] = [],
        own: Stored[] = []
      for (const one of list) {
        const now = news.get(one.id)
        const chosen = isGone(one) || !one.sent
        if (!chosen && !now) old.push(one)
        else if (chosen) own.push(one)
        else if (one.moved && now?.size) own.push({ ...one, ...sizeOf(now.size) })
        else continue
        news.delete(one.id)
      }
      return [...old, ...[...news.values()].flatMap(received), ...own]
    }),
  )
}

const sameBlock = (a: BlockPlace, b: BlockPlace) =>
  a.kind === b.kind &&
  (a.nth === undefined || b.nth === undefined
    ? a.from === b.from
    : a.nth === b.nth && a.file === b.file && a.start === b.start)

/**
 * Brings the sizes of a device together with those of the server for the first time. For a
 * block that has one there, that one counts. The server gets the others.
 */
export function joinSizes(sizes: KeptSize[]) {
  const all = byEntry(sizes)
  return [...new Set([...entries(), ...all.keys()])].every((entry) =>
    update(entry, (list) => {
      const theirs = (all.get(entry) ?? []).flatMap(received)
      const own = list.flatMap((one) => {
        if (isGone(one) || theirs.some((other) => other.id === one.id || sameBlock(other, one))) return []
        const { sent: _sent, moved: _moved, ...rest } = one
        return { ...rest, id: older(one.id) ? crypto.randomUUID() : one.id }
      })
      return [...theirs, ...own]
    }),
  )
}

/** What waits for the server. */
export interface Waiting {
  entry: string
  one: Stored
}

export function waitingSizes(): Waiting[] {
  waits = false
  return entries().flatMap((entry) =>
    readSizes(entry)
      .filter(isNew)
      .map((one) => ({ entry, one })),
  )
}
/** A failed attempt leaves them for the next one. */
export function waitLonger() {
  waits = true
}

/** The change as the server gets it. Without a size it says where the block is, and with neither that it's gone. */
export function changeOf({ entry, one }: Waiting): KeptSize {
  const { id } = one
  return isGone(one)
    ? { entry, id }
    : { entry, id, place: placeOf(one), size: one.sent ? undefined : sizeOf(one) }
}

/** The server has these. What was changed again meanwhile goes on waiting. */
export function settleSizes(sent: Waiting[]) {
  const same = new Map(sent.map(({ entry, one }) => [`${entry}\n${one.id}`, JSON.stringify(one)]))
  for (const entry of new Set(sent.map((one) => one.entry)))
    put(
      entry,
      readSizes(entry).flatMap((one) => {
        if (same.get(`${entry}\n${one.id}`) !== JSON.stringify(one)) return one
        if (isGone(one)) return []
        const { moved: _moved, ...rest } = one
        return { ...rest, sent: true }
      }),
    )
}

/** Up to where this device knows what the server has, or nothing before the first time. */
export function sizeCursor(vaultId: string) {
  const cursor = read(cursorOf + vaultId)
  return cursor === null ? undefined : Number(cursor)
}
export function keepSizeCursor(vaultId: string, cursor: number) {
  write(cursorOf + vaultId, String(cursor))
}
