import { StateEffect, type EditorState, type Extension } from '@codemirror/state'
import { EditorView, layer, RectangleMarker, ViewPlugin } from '@codemirror/view'
import { takenBlocks } from '../text/presentation'

// What a selection looks like. The browser highlights text. A drawn block that the selection
// takes in gets one tint over all of it instead, as the browser would only highlight the
// scraps of text in it. One that is selected alone has a frame, and stays in its own colors.

interface Tinted {
  box: DOMRect
  /** Pictures have smaller corners than other blocks. */
  picture: boolean
  /** Whether it has a frame in place of the tint. */
  framed: boolean
}

// A file that shows only its name has no frame.
const isFramed = (host: Element) =>
  host.classList.contains('fr-selected') && !!host.querySelector('.fr-handles')?.getClientRects().length

// What there is to see of a drawn block. The pictures of a gallery and a table can be wider
// than their frame, which scrolls then.
function shape(host: Element): Tinted {
  const strip = host.querySelector('.fr-gallery .fr-strip')
  const pictures = [...(strip ?? host).querySelectorAll('.fr-picture')]
  const frame = strip ?? pictures[0] ?? host.querySelector('.fr-frame') ?? host
  const grid = frame.querySelector('.fr-grid')
  const outer = frame.getBoundingClientRect()
  const parts = (strip ? pictures : grid ? [grid] : []).map((part) => part.getBoundingClientRect())
  const look = { picture: !!pictures.length, framed: isFramed(host) }
  if (!parts.length) return { box: outer, ...look }
  const left = Math.max(outer.left, Math.min(...parts.map((part) => part.left))),
    top = Math.max(outer.top, Math.min(...parts.map((part) => part.top))),
    right = Math.min(outer.right, Math.max(...parts.map((part) => part.right))),
    bottom = Math.min(outer.bottom, Math.max(...parts.map((part) => part.bottom)))
  return { box: new DOMRect(left, top, right - left, bottom - top), ...look }
}

/** What there is to see of a drawn block. */
export const blockBox = (host: Element) => shape(host).box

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
      return { box, picture: false, framed: false }
    }
    const host = hosts.get(from) ?? hosts.get(view.state.doc.lineAt(from).from)
    return host ? shape(host) : []
  })
}

const moved = StateEffect.define()
/** Lets the tint follow what is in a block, which can change while the page around it stays. */
export function followTaken(view: EditorView) {
  if (view.state.facet(takenBlocks).length) view.dispatch({ effects: moved.of(null) })
}
// A gallery or a wide table is scrolled to the side.
const followScroll = ViewPlugin.define((view) => {
  const { contentDOM } = view
  const follow = () => followTaken(view)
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
    transactions.some((tr) => tr.effects.some((effect) => effect.is(moved))),
  markers(view) {
    const { scrollDOM } = view
    const page = scrollDOM.getBoundingClientRect()
    const x = scrollDOM.scrollLeft - page.left,
      y = scrollDOM.scrollTop - page.top
    return takenBoxes(view)
      .filter(({ framed }) => !framed)
      .map(({ box: { left, top, width, height }, picture }) => {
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
