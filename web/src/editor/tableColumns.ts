import type { EditorView } from '@codemirror/view'
import { sizesFor } from './layout'
import { pointerDrag } from './pointerDrag'
import type { PreviewSizes } from './resize'

const narrowest = 64
const widest = 4096

/**
 * The widths of a table's columns, with a handle at the edge of each one. They
 * belong to the layout of the note on this device, not to its Markdown.
 */
export class TableColumns {
  /** The width of each column in pixels, once someone has chosen them. */
  widths?: number[]
  private readonly header: HTMLTableCellElement[]
  private readonly handles: HTMLElement[]
  private readonly sizes: PreviewSizes | undefined
  private readonly unwatch: (() => void) | undefined

  constructor(
    private readonly table: HTMLTableElement,
    view: EditorView,
    /** Where the table begins and ends in the note. */
    private readonly range: () => { from: number; to: number },
  ) {
    this.header = [...table.rows[0].cells]
    this.handles = this.header.map((_, col) => this.handle(col))
    this.sizes = sizesFor.get(view)
    this.unwatch = this.sizes?.listen(this.load)
    this.load()
  }

  /** Takes the widths over after a column was added, removed or moved. */
  use(widths?: number[]) {
    if (widths?.length !== this.header.length) return
    this.widths = widths
    this.save()
    this.load()
  }

  destroy() {
    this.unwatch?.()
    for (const handle of this.handles) handle.remove()
  }

  /** Makes a column as wide as its text. */
  fit(col: number) {
    const { table, header } = this
    const widths = (this.widths ??= this.measure())
    table.style.tableLayout = 'auto'
    table.style.width = 'max-content'
    for (const cell of header) cell.style.width = ''
    widths[col] = Math.min(widest, header[col].offsetWidth)
    this.apply()
    this.save()
  }

  private get saved() {
    return this.sizes?.get(this.range().from, 'table')
  }
  private save() {
    const { from, to } = this.range()
    const { fullWidth, height = 0 } = this.saved ?? {}
    this.sizes?.set(from, to, 'table', { width: 0, fullWidth, height, columns: this.widths })
  }
  private load = () => {
    const { table, header, saved } = this
    table.style.height = saved?.height ? `${saved.height}px` : ''
    table.style.width = saved?.fullWidth ? 'var(--ed-full)' : saved?.width ? `${saved.width}px` : ''
    table.style.tableLayout = ''
    for (const cell of header) cell.style.width = ''
    this.widths = saved?.columns?.length === header.length ? saved.columns.slice() : undefined
    this.apply()
  }
  private apply() {
    const { table, header, widths } = this
    if (!widths) return
    const total = widths.reduce((sum, width) => sum + width, 0)
    const full = this.saved?.fullWidth
    table.style.tableLayout = 'fixed'
    table.style.width = full ? 'var(--ed-full)' : `${total}px`
    header.forEach((cell, col) => {
      cell.style.width = full ? `${(100 * widths[col]) / total}%` : `${widths[col]}px`
    })
  }
  private measure() {
    return this.header.map((cell) => cell.offsetWidth)
  }

  private handle(col: number) {
    const handle = document.createElement('span')
    handle.className = 'fr-column-resize'
    handle.title = 'Resize column · Double-click to fit'
    handle.ondblclick = () => this.fit(col)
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
        else if (this.widths) this.save()
      },
    })
  }
}
