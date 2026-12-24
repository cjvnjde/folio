import type { ChangeDesc } from '@codemirror/state'
import { readStoredJSON, store } from '../lib/storage'
import { Places } from './places'

export interface Size {
  fullWidth?: boolean
  width: number
  height: number
}
export interface SavedSize extends Size {
  columns?: number[]
  from: number
  to: number
  kind: string
}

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

// Track occurrences, not URLs: the same picture can be a thumbnail in one
// paragraph and full size in another. Presentation stays out of the Markdown.
export function mapSizes(sizes: SavedSize[], changes: ChangeDesc) {
  let next: SavedSize[] | undefined
  for (let i = 0; i < sizes.length; ++i) {
    const size = sizes[i]
    const from = changes.mapPos(size.from, 1),
      to = changes.mapPos(size.to, -1)
    if (from === size.from && to === size.to) next?.push(size)
    else {
      next ??= sizes.slice(0, i)
      if (from < to) next.push({ ...size, from, to })
    }
  }
  return next ?? sizes
}

export const maximum = 8192
export class PreviewSizes {
  private readonly key: string
  private sizes: SavedSize[] = []
  private pending?: number
  private measured = new Map<string, number>()
  private listeners = new Set<() => void>()
  // How far each gallery is scrolled.
  readonly scrolled = new Places<number>()

  measure(key: string, height?: number) {
    if (height && height > 0) {
      this.measured.set(key, height)
      if (this.measured.size > 128) this.measured.delete(this.measured.keys().next().value!)
    }
    return this.measured.get(key)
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

  set(from: number, to: number, kind: string, size?: Size & { columns?: number[] }) {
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
