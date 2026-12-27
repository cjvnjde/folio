import { EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { formatting } from '../text/presentation'

/**
 * Where a click on a symbol puts the caret. The bullet or number of a list item is no text
 * to type in, so that is right before the item's text. Any other symbol shows its Markdown.
 */
export function symbolPlace(view: EditorView, symbol: Element) {
  const from = view.posAtDOM(symbol)
  let place = from
  view.state.facet(formatting)?.hidden.between(from, from, (start, end, { spec }) => {
    if (start === from && spec.item) place = end
  })
  return place
}

// The caret goes there with the press. The browser would first put it on the nearer side of
// the symbol, and CodeMirror selects the symbol when the pointer moves a little on it.
export const symbolClicks = EditorView.mouseSelectionStyle.of((view, { target, button, detail }) => {
  const symbol = (target as Element).closest('[data-symbol]')
  if (!symbol || button) return null
  // The press can draw the symbol anew or show its Markdown, so remember where it was.
  const { left, right, top, bottom } = symbol.getBoundingClientRect()
  let before = view.state.selection.main,
    start = symbolPlace(view, symbol)
  function around(pos: number) {
    const { doc } = view.state
    if (detail < 2) return EditorSelection.cursor(pos)
    if (detail === 2) return view.state.wordAt(pos) ?? EditorSelection.cursor(pos)
    const line = doc.lineAt(pos)
    return EditorSelection.range(line.from, Math.min(line.to + 1, doc.length))
  }
  return {
    get({ target, clientX: x, clientY: y }, extend) {
      const on = symbol.contains(target as Node) || (x >= left && x < right && y >= top && y < bottom)
      const pos = on ? start : view.posAtCoords({ x, y }, false)
      const first = around(start),
        last = around(pos)
      if (extend) return EditorSelection.create([before.extend(last.from, last.to)])
      const from = Math.min(first.from, last.from),
        to = Math.max(first.to, last.to)
      return pos < start ? EditorSelection.single(to, from) : EditorSelection.single(from, to)
    },
    update({ docChanged, changes }) {
      if (!docChanged) return
      start = changes.mapPos(start)
      before = before.map(changes)
    },
  }
})
