import { StateEffect, type EditorState, type Extension } from '@codemirror/state'
import { EditorView, layer, RectangleMarker, ViewPlugin } from '@codemirror/view'
import { takenBlocks } from '../text/presentation'

// What a selection looks like. The browser highlights text. A drawn block that the selection
// takes in gets one tint over all of it instead, as the browser would only highlight the
// scraps of text in it.

interface Tinted {
  box: DOMRect
  /** Pictures have smaller corners than other blocks. */
  picture: boolean
}

// What there is to see of a drawn block. The pictures of a gallery and a table can be wider
// than their frame, which scrolls then.
function shape(host: Element): Tinted {
  const strip = host.querySelector('.fr-gallery .fr-strip')
  const pictures = [...(strip ?? host).querySelectorAll('.fr-picture')]
  const frame = strip ?? pictures[0] ?? host.querySelector('.fr-frame') ?? host
  const grid = frame.querySelector('.fr-grid')
  const outer = frame.getBoundingClientRect()
  const parts = (strip ? pictures : grid ? [grid] : []).map((part) => part.getBoundingClientRect())
  const picture = !!pictures.length
  if (!parts.length) return { box: outer, picture }
  const left = Math.max(outer.left, Math.min(...parts.map((part) => part.left))),
    top = Math.max(outer.top, Math.min(...parts.map((part) => part.top))),
    right = Math.min(outer.right, Math.max(...parts.map((part) => part.right))),
    bottom = Math.min(outer.bottom, Math.max(...parts.map((part) => part.bottom)))
  return { box: new DOMRect(left, top, right - left, bottom - top), picture }
}

/** Where the blocks are on the screen that the selection takes in. */
export function takenBoxes(view: EditorView): Tinted[] {
  const blocks = view.state.facet(takenBlocks)
  const { from, to } = view.viewport
  const shown = blocks.filter((block) => block.from <= to && block.to >= from)
  if (!shown.length) return []
  const content = view.contentDOM.getBoundingClientRect()
  const hosts = new Map<number, Element>()
  if (shown.some(({ widget }) => widget))
    for (const host of view.contentDOM.querySelectorAll('[contenteditable="false"]'))
      if (!host.parentElement!.closest('[contenteditable="false"]')) hosts.set(view.posAtDOM(host), host)
  return shown.flatMap(({ from, to, widget, inset }) => {
    if (!widget) {
      const top = view.documentTop + view.lineBlockAt(from).top,
        bottom = view.documentTop + view.lineBlockAt(to).bottom
      const box = new DOMRect(content.left + inset, top, content.width - 2 * inset, bottom - top)
      return { box, picture: false }
    }
    const host = hosts.get(from) ?? hosts.get(view.state.doc.lineAt(from).from)
    return host ? shape(host) : []
  })
}

// A gallery or a wide table was scrolled to the side.
const scrolled = StateEffect.define()
const followScroll = ViewPlugin.define((view) => {
  const { contentDOM } = view
  const follow = () => {
    if (view.state.facet(takenBlocks).length) view.dispatch({ effects: scrolled.of(null) })
  }
  contentDOM.addEventListener('scroll', follow, { capture: true, passive: true })
  return { destroy: () => contentDOM.removeEventListener('scroll', follow, { capture: true }) }
})

const tint = layer({
  above: true,
  class: 'folio-tint-layer',
  update: ({ docChanged, viewportChanged, geometryChanged, startState, state, transactions }) =>
    docChanged ||
    viewportChanged ||
    geometryChanged ||
    startState.facet(takenBlocks) !== state.facet(takenBlocks) ||
    transactions.some((tr) => tr.effects.some((effect) => effect.is(scrolled))),
  markers(view) {
    const { scrollDOM } = view
    const page = scrollDOM.getBoundingClientRect()
    const x = scrollDOM.scrollLeft - page.left,
      y = scrollDOM.scrollTop - page.top
    return takenBoxes(view).map(({ box: { left, top, width, height }, picture }) => {
      const look = picture ? 'folio-tint is-picture' : 'folio-tint'
      return new RectangleMarker(look, left + x, top + y, width, height)
    })
  },
})

// The browser draws a small bar in each empty line. It only helps where nothing else is
// selected.
const hasText = ({ doc, selection: { main } }: EditorState) => {
  for (let pos = main.from; pos < main.to; pos += 1000)
    if (/\S/.test(doc.sliceString(pos, Math.min(main.to, pos + 1000)))) return true
  return false
}

export const selectionTint: Extension = [
  tint,
  followScroll,
  EditorView.contentAttributes.compute(['doc', 'selection'], (state): Record<string, string> =>
    hasText(state) ? { class: 'folio-selects-text' } : {},
  ),
]
