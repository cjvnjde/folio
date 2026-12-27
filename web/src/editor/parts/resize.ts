import type { ChangeDesc } from '@codemirror/state'
import type { BlockSize } from '../../api'
import { isGone, keepSizes, readSizes, watchSizes, type Kept } from '../../sync/blockSizes'
import { blockMarks } from './blockMarks'
import { Places } from '../text/places'
import type { Span } from '../text/textChanges'

/** The size of a block. A table has the widths of its columns as well. */
export type { BlockSize }
export type Size = Omit<BlockSize, 'columns'>
export interface SavedSize extends BlockSize, Span {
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

/**
 * The sizes that were chosen for the blocks of a note, on any device. Each open note follows
 * its blocks through the edits that it sees. What it keeps for the others is only what changed
 * here, so that none takes back what another one did.
 */
export class PreviewSizes {
  private sizes: Kept[] = []
  // Of blocks that are not in the text. It can be older than the one where they come from.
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
    const key = `${this.id}\n${source}`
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
    private readonly id: string,
    private doc: Doc,
  ) {
    this.take()
  }

  /** Shows what is chosen in other tabs and on other devices, until the result is called. */
  watch() {
    const unwatch = watchSizes(this.id, () => {
      this.take()
      this.refresh()
    })
    const flush = () => {
      if (this.pending) this.save()
    }
    window.addEventListener('pagehide', flush)
    return () => {
      unwatch()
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
    if (this.waiting.length) this.take()
  }

  // Takes over what is kept, and finds the blocks of what comes from elsewhere. Here it is known
  // best where the own ones are.
  private take() {
    const text = this.doc.toString()
    const marks = blockMarks(text)
    const own = new Map(this.sizes.map((one) => [one.id, one]))
    const chosen = this.sizes.filter(({ id }) => this.chosen.has(id))
    const unsure: Kept[] = []
    this.sizes = []
    this.waiting = []
    const put = (one: Kept, { from, to }: Span) => {
      // Two devices chose a size for one block. The later one counts.
      const before = this.sizes.find((other) => other.kind === one.kind && other.from === from)
      if (before) this.gone.add(before.id)
      this.sizes = this.sizes.filter((other) => other !== before)
      this.sizes.push({ ...one, from, to })
    }
    // Only of an embed is it known where it ends now.
    const spanOf = ({ from, to, kind, file }: Kept, found: Span) =>
      file === undefined || kind === 'gallery'
        ? { from: found.from, to: Math.min(text.length, found.from + to - from) }
        : found
    for (const one of readSizes(this.id)) {
      if (isGone(one) || this.gone.has(one.id) || this.chosen.has(one.id)) continue
      const size = { ...one, width: Math.min(maximum, one.width), height: Math.min(maximum, one.height) }
      const known = own.get(one.id)
      const { nth } = size
      if (known) put({ ...known, ...sizeOf(size) }, known)
      else if (nth === undefined) {
        if (size.to <= text.length) put(size, size)
        else this.waiting.push(size)
      } else {
        const found = marks.find({ ...size, nth })
        if (found && marks.at(found).nth === nth) put(size, spanOf(size, found))
        else unsure.push(size)
      }
    }
    for (const one of chosen) put(one, one)
    // There are fewer of the same blocks than where it comes from. The others can be on their way.
    for (const one of unsure) {
      const found = marks.find({ ...one, nth: one.nth! })
      if (found && !this.get(found.from, one.kind)) put(one, spanOf(one, found))
      else this.waiting.push(one)
    }
  }

  private save = () => {
    clearTimeout(this.pending)
    this.pending = undefined
    const marks = blockMarks(this.doc.toString())
    const here = new Map(this.sizes.map((one) => [one.id, { ...one, ...marks.at(one) }]))
    const kept = readSizes(this.id).flatMap((one) => {
      if (this.gone.has(one.id) || this.chosen.has(one.id)) return []
      const own = here.get(one.id)
      if (!own || isGone(one)) return one
      const { from, to, file, start, nth } = own
      const stays =
        file === one.file && start === one.start && nth === one.nth && to - from === one.to - one.from
      return { ...one, from, to, file, start, nth, ...(!stays && { moved: true }) }
    })
    kept.push(...[...this.gone].map((id) => ({ id, gone: true as const })))
    kept.push(...[...this.chosen].flatMap((id) => here.get(id) ?? []))
    if (!keepSizes(this.id, kept)) return
    this.chosen.clear()
    this.gone.clear()
  }
}
