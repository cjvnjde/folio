import { WidgetType } from '@codemirror/view'
import { renderPart } from '../render/renderPart'
import type { CellPage } from '../text/presentation'
import type { EditorProps } from '../types'
import type { OtherNotes } from '../views/views'

// What ends each file. Its element can go on with a later widget like the one that drew it.
const endings = new WeakMap<HTMLElement, AbortController>()

/** A picture or another file in the open cell of a table, as the cell shows it. */
export class CellPart extends WidgetType {
  constructor(
    readonly source: string,
    readonly page: CellPage,
    readonly props: EditorProps,
    readonly others: OtherNotes,
  ) {
    super()
  }
  override eq(other: CellPart) {
    return other.source === this.source
  }
  toDOM() {
    const host = document.createElement('span')
    host.className = 'folio-cell-part'
    // It is on the page already, and must not flicker when the cell opens.
    const drawn = this.page.drawn.get(this.source)
    if (drawn) host.append(drawn.cloneNode(true))
    else {
      const closing = new AbortController()
      endings.set(host, closing)
      renderPart(host, this.source, this.props, closing.signal, this.others).catch(() => {
        if (!closing.signal.aborted) host.textContent = this.source
      })
    }
    return host
  }
  override destroy(host: HTMLElement) {
    endings.get(host)?.abort()
  }
}
