import type { ChangeDesc } from '@codemirror/state'
import { readStoredJSON, store } from '../../lib/storage'
import { blockMarks, type Mark } from './blockMarks'
import { Places } from '../text/places'
import type { Span } from '../text/textChanges'

export interface Size {
  fullWidth?: boolean
  width: number
  height: number
}
/** The size of a block. A table has the widths of its columns as well. */
export interface BlockSize extends Size {
  columns?: number[]
}
export interface SavedSize extends BlockSize {
  from: number
  to: number
  kind: string
}

/** Whether two sizes look the same. Without one, a block has its own. */
export const sameSize = (a?: BlockSize, b?: BlockSize) =>
  a && b
    ? a.width === b.width &&
      a.height === b.height &&
      !a.fullWidth === !b.fullWidth &&
      a.columns?.join() === b.columns?.join()
    : a === b

const sizeOf = ({ width, height, fullWidth, columns }: BlockSize) => ({ width, height, fullWidth, columns })

const between = (value: unknown, least: number, most: number) =>
  Number.isInteger(value) && Number(value) >= least && Number(value) <= most

/**
 * A size as this browser keeps it. Its ID tells the tabs which one another tab changed. Its mark
 * finds the block again. An older version of the app kept neither of them.
 */
interface Kept extends SavedSize, Partial<Mark> {
  id: string
}

// What this browser kept can be older than this version of the app, or damaged.
function isKept(value: unknown): value is SavedSize & Partial<Kept> {
  if (typeof value !== 'object' || !value) return false
  const { kind, from, to, width, height, fullWidth, columns, id, file, start, nth } = value as Record<
    string,
    unknown
  >
  return (
    typeof kind === 'string' &&
    between(from, 0, Infinity) &&
    between(to, Number(from) + 1, Infinity) &&
    between(width, 0, 16384) &&
    between(height, 0, 16384) &&
    (fullWidth === undefined || typeof fullWidth === 'boolean') &&
    (columns === undefined || (Array.isArray(columns) && columns.every((n) => between(n, 1, 4096)))) &&
    [id, file, start].every((text) => text === undefined || typeof text === 'string') &&
    (nth === undefined || between(nth, 0, Infinity))
  )
}

/** Follows a block through an edit. Gives nothing when the block is gone after it. */
export function follow<T extends Span>(block: T, changes: ChangeDesc): T | undefined {
  const from = changes.mapPos(block.from, 1),
    to = changes.mapPos(block.to, -1)
  if (from === block.from && to === block.to) return block
  return from < to ? { ...block, from, to } : undefined
}

// Track occurrences, not URLs: the same picture can be a thumbnail in one
// paragraph and full size in another. Presentation stays out of the Markdown.
export function mapSizes<T extends SavedSize>(sizes: T[], changes: ChangeDesc) {
  const next = sizes.flatMap((size) => follow(size, changes) ?? [])
  return next.length === sizes.length && next.every((size, i) => size === sizes[i]) ? sizes : next
}

// How high blocks were when they were last drawn, by note and source. A note that opens
// again keeps their places free, so its text doesn't shift when they are there.
const measured = new Map<string, number>()

export const maximum = 8192
/** The text of a note, as a string or as the editor has it. */
type Doc = Pick<string, 'length' | 'toString'>
// Sizes of blocks that are gone stay until there are this many newer ones.
const most = 300

/**
 * The sizes that were chosen for the blocks of a note. Each tab of this browser follows its
 * blocks through the edits that it sees. What it keeps for all tabs is only what changed here,
 * so that no tab takes back what another one did.
 */
export class PreviewSizes {
  private readonly key: string
  private sizes: Kept[] = []
  // Of blocks that are not in the text. It can be older than the one in the tab they come from.
  private waiting: Kept[] = []
  // The sizes that were chosen and taken away here since the last time they were saved.
  private readonly chosen = new Set<string>()
  private readonly gone = new Set<string>()
  private pending?: number
  private listeners = new Set<() => void>()
  // How far each gallery is scrolled.
  readonly scrolled = new Places<number>()

  /** The height of a block with this source when it was last drawn, or takes it down. */
  measure(source: string, height?: number) {
    const key = `${this.key}\n${source}`
    if (height && height > 0) {
      measured.delete(key)
      measured.set(key, height)
      if (measured.size > 500) measured.delete(measured.keys().next().value!)
    }
    return measured.get(key)
  }
  listen(listener: () => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  refresh() {
    for (const listener of this.listeners) listener()
  }

  constructor(
    id: string,
    private doc: Doc,
  ) {
    this.key = `folio.previewSizes.${id}`
    this.take()
  }

  /** Shows what is chosen in other tabs, until the result is called. */
  watch() {
    const follow = ({ key }: StorageEvent) => {
      if (key !== null && key !== this.key) return
      this.take()
      this.refresh()
    }
    const flush = () => {
      if (this.pending) this.save()
    }
    window.addEventListener('storage', follow)
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('storage', follow)
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }

  /** The size of the block between two places. A row of pictures can have got a new first one. */
  get(from: number, kind: string, to = from + 1): SavedSize | undefined {
    return this.sizes.find((s) => s.kind === kind && s.from >= from && s.from < to)
  }

  set(from: number, to: number, kind: string, size?: BlockSize) {
    // A picture in a row keeps the size that it has on its own.
    const before = this.sizes.filter((s) => s.kind === kind && s.to > from && s.from < to)
    this.sizes = this.sizes.filter((one) => !before.includes(one))
    for (const { id } of before) this.gone.add(id)
    if (size) {
      const id = before[0]?.id ?? crypto.randomUUID()
      this.gone.delete(id)
      this.chosen.add(id)
      this.sizes.push({
        id,
        from,
        to,
        kind,
        width: size.width,
        fullWidth: size.fullWidth,
        height: size.height,
        columns: size.columns?.slice(),
      })
    }
    this.save()
  }

  /** The sizes of blocks that an edit takes away. */
  lost(changes: ChangeDesc) {
    return this.sizes.filter((size) => !follow(size, changes))
  }

  /** All sizes in a part of the note, such as those of a row and of its pictures. */
  within({ from, to }: Span): SavedSize[] {
    return this.sizes.filter((size) => size.from >= from && size.to <= to)
  }

  /** Follows the blocks through an edit, which leads to this text. */
  map(changes: ChangeDesc, doc: Doc) {
    this.doc = doc
    this.scrolled.map(changes)
    for (const { id } of this.lost(changes)) this.gone.add(id)
    const changed = this.sizes.some(({ from, to }) => changes.touchesRange(from, to))
    const sizes = mapSizes(this.sizes, changes)
    if (sizes !== this.sizes || changed) this.pending ??= window.setTimeout(this.save, 500)
    this.sizes = sizes
    if (this.waiting.length) this.place(this.waiting)
  }

  private read(): Kept[] {
    const stored = readStoredJSON(this.key)
    if (!Array.isArray(stored)) return []
    return stored.filter(isKept).map((size) => ({
      ...size,
      // The same one in each tab.
      id: size.id ?? `${size.kind}@${size.from}`,
      width: Math.min(maximum, size.width),
      height: Math.min(maximum, size.height),
    }))
  }

  // Finds the blocks of sizes that come from elsewhere.
  private place(sizes: Kept[]) {
    const marks = blockMarks(this.doc.toString())
    this.waiting = []
    for (const one of sizes) {
      const { from, to, kind, nth } = one
      const found = nth === undefined ? one.to <= this.doc.length && one : marks.find({ ...one, nth })
      if (!found) {
        this.waiting.push(one)
        continue
      }
      // Only of an embed is it known where it ends now.
      const whole = one.file === undefined || kind === 'gallery'
      const end = whole ? Math.min(this.doc.length, found.from + to - from) : found.to
      this.sizes.push({ ...one, from: found.from, to: end })
    }
  }

  // Takes over what is kept. This tab knows best where its own blocks are.
  private take() {
    const stored = new Map(this.read().map((one) => [one.id, one]))
    const known = this.sizes.flatMap((own) => {
      const now = stored.get(own.id)
      stored.delete(own.id)
      if (this.chosen.has(own.id)) return own
      return now ? { ...own, ...sizeOf(now) } : []
    })
    this.sizes = known
    this.place([...stored.values()].filter(({ id }) => !this.gone.has(id)))
  }

  private save = () => {
    clearTimeout(this.pending)
    this.pending = undefined
    const marks = blockMarks(this.doc.toString())
    const here = new Map(this.sizes.map((one) => [one.id, { ...one, ...marks.at(one) }]))
    const kept = this.read().flatMap((one) => {
      const { id } = one
      if (this.gone.has(id) || this.chosen.has(id)) return []
      const own = here.get(id)
      return own ? { ...own, ...sizeOf(one) } : one
    })
    kept.push(...[...this.chosen].flatMap((id) => here.get(id) ?? []))
    const text = kept.length ? JSON.stringify(kept.slice(-most)) : null
    if (!store(this.key, text)) return
    this.chosen.clear()
    this.gone.clear()
  }
}
