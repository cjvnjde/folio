import type { EditorView } from '@codemirror/view'
import { commitLayout, sizesFor } from '../render/layout'
import { takeKeys } from '../render/openView'
import { pointerDrag } from '../parts/pointerDrag'
import { sameSize, type BlockSize, type PreviewSizes } from '../parts/resize'
import type { Span } from '../text/textChanges'

const narrowest = 64
const widest = 4096
// Text would wrap in a column that is a part of a pixel too narrow for it.
const widthOf = (cell: HTMLElement) => Math.ceil(cell.getBoundingClientRect().width)

/**
 * The widths of a table's columns, with a handle at the edge of each one. They
 * belong to the layout of the note on this device, not to its Markdown.
 */
export class TableColumns {
  /** The width of each column in pixels, once someone has chosen them. */
  widths?: number[]
  private shown?: BlockSize
  private readonly header: HTMLTableCellElement[]
  private readonly handles: HTMLElement[]
  private readonly sizes: PreviewSizes | undefined
  private readonly unwatch: (() => void) | undefined

  constructor(
    private readonly table: HTMLTableElement,
    private readonly view: EditorView,
    /** Where the table begins and ends in the note. */
    private readonly range: () => Span,
    /** Called when the columns get other widths. */
    private readonly resized: () => void,
  ) {
    this.header = [...table.rows[0].cells]
    this.handles = this.header.map((_, col) => this.handle(col))
    this.sizes = sizesFor.get(view)
    this.unwatch = this.sizes?.listen(() => {
      if (!sameSize(this.saved, this.shown)) this.load()
    })
    this.load()
  }

  destroy() {
    this.unwatch?.()
    for (const handle of this.handles) handle.remove()
  }

  /** The size of the table with other columns. */
  sized(columns: number[]) {
    const { fullWidth, height = 0 } = this.saved ?? {}
    return { width: 0, fullWidth, height, columns }
  }
  /** Takes other widths, as a step to undo. */
  use(widths: number[]) {
    return commitLayout(this.view, [{ ...this.range(), kind: 'table', size: this.sized(widths) }])
  }
  /** Makes a column as wide as its text. */
  fit(col: number) {
    const { table, header } = this
    const widths = (this.widths ??= this.measure())
    table.style.tableLayout = 'auto'
    table.style.width = 'max-content'
    for (const cell of header) cell.style.width = ''
    widths[col] = Math.min(widest, widthOf(header[col]))
    this.apply()
    return this.use(widths)
  }

  private get saved() {
    return this.sizes?.get(this.range().from, 'table')
  }
  private load() {
    const { table, header, saved } = this
    this.shown = saved
    table.style.height = saved?.height ? `${saved.height}px` : ''
    table.style.width = saved?.fullWidth ? 'var(--ed-full)' : saved?.width ? `${saved.width}px` : ''
    table.style.tableLayout = ''
    for (const cell of header) cell.style.width = ''
    this.widths = saved?.columns?.length === header.length ? saved.columns.slice() : undefined
    this.apply()
  }
  private apply() {
    const { table, header, widths } = this
    if (widths) {
      const total = widths.reduce((sum, width) => sum + width, 0)
      const full = this.saved?.fullWidth
      table.style.tableLayout = 'fixed'
      table.style.width = full ? 'var(--ed-full)' : `${total}px`
      header.forEach((cell, col) => {
        cell.style.width = full ? `${(100 * widths[col]) / total}%` : `${widths[col]}px`
      })
    }
    this.resized()
  }
  private measure() {
    return this.header.map(widthOf)
  }
  // A cell that is selected keeps the focus, and undo works there as well.
  private takeKeys() {
    if (!this.table.contains(document.activeElement?.closest('td, th') ?? null)) takeKeys(this.view)
  }

  private handle(col: number) {
    const handle = document.createElement('span')
    handle.className = 'fr-column-resize'
    handle.title = 'Resize column · Double-click to fit'
    handle.ondblclick = () => {
      if (this.fit(col)) this.takeKeys()
    }
    handle.onpointerdown = (event) => {
      if (event.button !== 0 || !event.isPrimary) return
      event.preventDefault()
      this.drag(handle, col, event)
    }
    this.header[col].append(handle)
    return handle
  }
  private drag(handle: HTMLElement, col: number, event: PointerEvent) {
    const original = this.widths
    // A table at full width shows its columns wider than they are saved.
    const widths = original && !this.saved?.fullWidth ? original.slice() : this.measure()
    const initial = widths[col]
    pointerDrag(handle, event, {
      move: (dx) => {
        const width = Math.min(widest, Math.max(narrowest, Math.round(initial + dx)))
        if (width === widths[col]) return
        widths[col] = width
        this.widths = widths
        this.apply()
      },
      end: (complete) => {
        if (!complete) this.load()
        else if (this.widths && this.use(this.widths)) this.takeKeys()
      },
    })
  }
}
