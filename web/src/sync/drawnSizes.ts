import { readStoredJSON, store } from '../lib/storage'
import { hash } from '../lib/text'

// How large blocks and pictures were when they were last drawn. A note that opens again keeps
// their places free, so its text doesn't move when they are there. After a reload, a device
// that stays signed in still has the numbers, but nothing of what they belong to.

/** The width and height of a picture, or only the height of a block. */
type Drawn = number[]

const storedAs = 'folio.drawnSizes'
const most = 2000

const sizes = new Map<string, Drawn>()
// What changed here since the last time. Another tab has sizes of its own.
const changed = new Set<string>()
let stays = false
let saving: number | undefined

function put(all: Map<string, Drawn>, key: string, size: Drawn) {
  all.delete(key)
  all.set(key, size)
  if (all.size > most) all.delete(all.keys().next().value!)
}

function stored(): [string, Drawn][] {
  const value = readStoredJSON(storedAs)
  if (!Array.isArray(value)) return []
  return value.filter(
    (one): one is [string, Drawn] =>
      Array.isArray(one) &&
      typeof one[0] === 'string' &&
      Array.isArray(one[1]) &&
      one[1].length > 0 &&
      one[1].every((side) => Number.isFinite(side) && side > 0),
  )
}

function save() {
  clearTimeout(saving)
  saving = undefined
  if (!stays || !changed.size) return
  const all = new Map(stored())
  for (const key of changed) if (sizes.has(key)) put(all, key, sizes.get(key)!)
  changed.clear()
  store(storedAs, JSON.stringify([...all]))
}

/** Says whether the sizes stay in the browser. Those that it has already count from now on. */
export function openDrawn(trusted: boolean) {
  stays = trusted
  if (!trusted) return store(storedAs, null)
  const now = [...sizes]
  sizes.clear()
  for (const [key, size] of [...stored(), ...now]) put(sizes, key, size)
  // Added once, however often this runs.
  window.addEventListener('pagehide', save)
}

/** Forgets all of them on this device. */
export function clearDrawn() {
  stays = false
  sizes.clear()
  changed.clear()
  store(storedAs, null)
}

/** How large something was when it was last drawn. */
export const drawnSize = (what: string): Drawn | undefined => sizes.get(hash(what))

/** Takes down how large something is. */
export function keepDrawn(what: string, ...size: Drawn) {
  if (!size.every((side) => side > 0)) return
  const key = hash(what)
  const rounded = size.map((side) => Math.round(side * 10) / 10)
  const same = sizes.get(key)?.join() === rounded.join()
  put(sizes, key, rounded)
  if (same) return
  changed.add(key)
  if (stays) saving ??= window.setTimeout(save, 1000)
}
