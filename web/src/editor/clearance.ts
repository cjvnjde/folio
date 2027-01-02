import { EditorView, tooltips, ViewPlugin } from '@codemirror/view'
import { holdBottomSpace } from './parts/bottomHold'
import { barSpace } from './parts/pageSize'
import { cellDrawing } from './text/presentation'

// Between a menu and the sides of the page.
const SIDE = 8

// Keeps the caret and its menus clear of the top bar and of the chat bar, which
// both float over the note. The spacer is as high as the chat bar.
export function clearance(spacer: HTMLElement) {
  let bottom = spacer.clientHeight
  function space(view: EditorView) {
    const { top, left, bottom: end, right } = view.dom.getBoundingClientRect()
    return { top: top + barSpace(view), left: left + SIDE, bottom: end - bottom, right: right - SIDE }
  }
  const extension = [
    EditorView.scrollMargins.of((view) => ({ bottom, top: 10 + barSpace(view) })),
    tooltips({ tooltipSpace: space }),
    // The menus of an open cell can use all the room of its note.
    cellDrawing.of(({ note }) => tooltips({ tooltipSpace: () => space(note) })),
    ViewPlugin.define((view) => {
      const release = holdBottomSpace(view.scrollDOM, view.contentDOM, () => view.requestMeasure())
      const visibleEnd = () => view.scrollDOM.getBoundingClientRect().bottom - bottom
      // Where the visible text ends. The first call of the observer tells.
      let floor = -Infinity
      const observer = new ResizeObserver(() => {
        const previous = floor
        const previousBottom = bottom
        bottom = spacer.clientHeight
        if (bottom !== previousBottom) view.requestMeasure()
        floor = visibleEnd()
        // The keyboard or a growing chat bar would cover the caret.
        if (!view.hasFocus || floor >= previous) return
        const { head } = view.state.selection.main
        const point = view.coordsAtPos(head)
        if (point && point.bottom > floor && point.top < previous)
          view.dispatch({ effects: EditorView.scrollIntoView(head) })
      })
      observer.observe(spacer)
      observer.observe(view.scrollDOM)
      return {
        destroy: () => {
          observer.disconnect()
          release()
        },
      }
    }),
  ]
  return { extension, bottom: () => bottom }
}
