import type { ChangeDesc } from '@codemirror/state'
import { readStoredJSON, store } from '../../lib/storage'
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

const between = (value: unknown, least: number, most: number) =>
  Number.isInteger(value) && Number(value) >= least && Number(value) <= most

// What this browser kept can be older than this version of the app, or damaged.
function isSavedSize(value: unknown): value is SavedSize {
  if (typeof value !== 'object' || !value) return false
  const { kind, from, to, width, height, fullWidth, columns } = value as Record<string, unknown>
  return (
    typeof kind === 'string' &&
    between(from, 0, Infinity) &&
    between(to, Number(from) + 1, Infinity) &&
    between(width, 0, 16384) &&
    between(height, 0, 16384) &&
    (fullWidth === undefined || typeof fullWidth === 'boolean') &&
    (columns === undefined || (Array.isArray(columns) && columns.every((n) => between(n, 1, 4096))))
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
export function mapSizes(sizes: SavedSize[], changes: ChangeDesc) {
  const next = sizes.flatMap((size) => follow(size, changes) ?? [])
  return next.length === sizes.length && next.every((size, i) => size === sizes[i]) ? sizes : next
}

// How high blocks were when they were last drawn, by note and source. A note that opens
// again keeps their places free, so its text doesn't shift when they are there.
const measured = new Map<string, number>()

export const maximum = 8192
export class PreviewSizes {
  private readonly key: string
  private sizes: SavedSize[] = []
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

  constructor(id: string, length: number) {
    this.key = `folio.previewSizes.${id}`
    const stored = readStoredJSON(this.key)
    if (!Array.isArray(stored)) return
    this.sizes = stored
      .filter((size) => isSavedSize(size) && size.to <= length)
      .map((size) => ({
        ...size,
        width: Math.min(maximum, size.width),
        height: Math.min(maximum, size.height),
      }))
  }

  /** The size of the block between two places. A row of pictures can have got a new first one. */
  get(from: number, kind: string, to = from + 1) {
    return this.sizes.find((s) => s.kind === kind && s.from >= from && s.from < to)
  }

  set(from: number, to: number, kind: string, size?: BlockSize) {
    // A picture in a row keeps the size that it has on its own.
    this.sizes = this.sizes.filter((s) => s.kind !== kind || s.to <= from || s.from >= to)
    if (size)
      this.sizes.push({
        from,
        to,
        kind,
        width: size.width,
        fullWidth: size.fullWidth,
        height: size.height,
        columns: size.columns?.slice(),
      })
    this.save()
  }

  /** The sizes of blocks that an edit takes away. */
  lost(changes: ChangeDesc) {
    return this.sizes.filter((size) => !follow(size, changes))
  }

  /** All sizes in a part of the note, such as those of a row and of its pictures. */
  within({ from, to }: Span) {
    return this.sizes.filter((size) => size.from >= from && size.to <= to)
  }

  map(changes: ChangeDesc) {
    this.scrolled.map(changes)
    const sizes = mapSizes(this.sizes, changes)
    if (sizes === this.sizes) return
    this.sizes = sizes
    if (!this.pending) this.pending = window.setTimeout(this.save, 500)
  }

  flush = () => {
    if (this.pending) this.save()
  }

  private save = () => {
    clearTimeout(this.pending)
    this.pending = undefined
    store(this.key, this.sizes.length ? JSON.stringify(this.sizes) : null)
  }
}
