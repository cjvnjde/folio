import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import type { SourceRange } from '../../markdown/passages'
import { selection } from '../text/buffer'
import { selectedCells } from '../tables/tableSelection'
import type { EditorProps } from '../types'

// The visible part of the selected text, or null when it is off the screen.
function selectedRect(view: EditorView, covered: number) {
  const { main } = view.state.selection
  const first = view.coordsAtPos(main.from, 1),
    last = view.coordsAtPos(main.to, -1)
  const bounds = view.scrollDOM.getBoundingClientRect()
  const visible = (point: typeof first) =>
    point && point.bottom >= bounds.top && point.top <= bounds.bottom - covered
  const top = visible(first) ? first! : visible(last) ? last! : null
  if (!top) {
    // A long selection can span both viewport edges. Both endpoints
    // can also belong to CodeMirror lines that are no longer mounted.
    const pos = view.lineBlockAtHeight(bounds.top + 16 - view.documentTop).from
    if (pos < main.from || pos > main.to) return null
    const body = view.contentDOM.getBoundingClientRect()
    return new DOMRect(body.left, bounds.top + 8, body.width, 20)
  }
  const end = visible(last) ? last! : top
  const left = Math.min(top.left, end.left),
    right = Math.max(top.right, end.right)
  return new DOMRect(left, top.top, right - left, top.bottom - top.top)
}

// Tells the app what is selected, in the text or in a table, and where the
// toolbar for it goes. `covered` is how much of the note the chat bar hides.
export function selectionReport(props: () => EditorProps, spacer: HTMLElement, covered: () => number) {
  const start = (view: EditorView) => {
    let reported = false
    // A jump, a match of the search or a mapped range after an AI edit still describes
    // a passage, but only an explicit pointer or keyboard selection opens its toolbar.
    let byUser = false
    const report = {
      read(): { range: SourceRange | null; rect: DOMRect | null } {
        const cells = selectedCells(view)
        if (cells) return { range: cells.range, rect: cells.bounds() }
        const range = selection(view.state)
        return { range, rect: range && byUser ? selectedRect(view, covered()) : null }
      },
      write({ range, rect }: { range: SourceRange | null; rect: DOMRect | null }) {
        if (range || reported) props().onSelection(range, rect)
        reported = !!range
      },
    }
    const measure = () => view.requestMeasure(report)
    const measureText = () => {
      if (!view.state.selection.main.empty) measure()
    }
    const measureCells = () => {
      if (reported || document.activeElement?.closest('.fr-grid')) measure()
    }
    const events = new AbortController()
    const { signal } = events
    document.addEventListener('selectionchange', measureCells, { signal })
    view.contentDOM.addEventListener('select', measureCells, { signal })
    view.contentDOM.addEventListener('focusout', measureCells, { signal })
    // Wide tables scroll sideways on their own.
    view.contentDOM.addEventListener('scroll', measureCells, { signal, capture: true })
    const observer = new ResizeObserver(measureText)
    observer.observe(spacer)
    observer.observe(view.scrollDOM)
    return {
      update({ transactions, selectionSet, docChanged, geometryChanged }: ViewUpdate) {
        for (const tr of transactions) {
          // Formatting it keeps the toolbar for the next style.
          if (tr.docChanged || tr.selection)
            byUser =
              (tr.isUserEvent('select') && !tr.isUserEvent('select.search')) ||
              (byUser && tr.isUserEvent('input.format'))
        }
        if (selectionSet || docChanged) measure()
        else if (geometryChanged) measureText()
      },
      scrolled() {
        if (reported) measure()
        else measureText()
      },
      destroy() {
        events.abort()
        observer.disconnect()
      },
    }
  }
  return ViewPlugin.define(start, {
    eventObservers: {
      scroll() {
        this.scrolled()
      },
    },
  })
}
