import { Facet, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  layer,
  ViewPlugin,
  type DecorationSet,
  type LayerMarker,
} from '@codemirror/view'
import { partKey } from '../../markdown/passages'
import type { Span } from '../text/textChanges'
import { partBox, type PartLook } from './partFrames'
import { lightInChat, partMarks, watchParts, type PartMark } from './partMarks'

// Marks what the chat points at in a text: the words in the text itself, and over it their numbers
// and the frames of what is drawn. Nothing of it is a part of the text.

/** Where a part shows apart from the text, on the screen. */
export interface Spot {
  box: DOMRect
  look: PartLook
  /** Where the part starts. */
  first?: boolean
}
interface Marking {
  /** Whether the text has a part. */
  has: (part: PartMark) => boolean
  /** Where the words of a part are. */
  find: (state: EditorState, part: PartMark) => Span | undefined
  /** Where a part shows that the text doesn't have as words. */
  spots?: (view: EditorView, part: PartMark, words?: Span) => Spot[]
}
const marking = Facet.define<Marking, Marking | undefined>({ combine: ([first]) => first })

interface Marked {
  parts: PartMark[]
  lit?: string
  words: DecorationSet
}
function read(state: EditorState): Marked {
  const { has, find } = state.facet(marking)!
  const { parts: all, onPage: lit } = partMarks()
  const parts = all.filter(has)
  const words = parts.flatMap((part) => {
    const at = find(state, part)
    if (!at || at.from >= at.to) return []
    const key = partKey(part)
    const names = ['folio-part', part.sent && 'is-sent', key === lit && 'is-lit']
    const attributes = { 'data-part': key }
    return Decoration.mark({ class: names.filter(Boolean).join(' '), attributes, part }).range(at.from, at.to)
  })
  return { parts, lit, words: Decoration.set(words, true) }
}

const changed = StateEffect.define()
const moved = StateEffect.define()
export const markedParts = StateField.define<Marked>({
  create: read,
  update(value, tr) {
    if (tr.effects.some((effect) => effect.is(changed))) return read(tr.state)
    return tr.docChanged ? { ...value, words: value.words.map(tr.changes) } : value
  },
  provide: (field) => EditorView.decorations.from(field, ({ words }) => words),
})

/** The words of the parts in a stretch of the text. */
export function wordsOfParts({ words, lit }: Marked, from: number, to: number) {
  const found: (Span & { part: PartMark; lit: boolean })[] = []
  words.between(from, to, (from, to, { spec }) => {
    const { part } = spec as { part: PartMark }
    found.push({ from, to, part, lit: partKey(part) === lit })
  })
  return found
}

class Marker implements LayerMarker {
  constructor(
    readonly part: PartMark,
    readonly spot: Spot,
    readonly lit: boolean,
    readonly x: number,
    readonly y: number,
  ) {}
  eq({ part, spot, lit, x, y }: Marker) {
    const { look, first, box } = this.spot
    return (
      part === this.part &&
      lit === this.lit &&
      look === spot.look &&
      first === spot.first &&
      x === this.x &&
      y === this.y &&
      box.width === spot.box.width &&
      box.height === spot.box.height
    )
  }
  draw() {
    const { part, spot, lit, x, y } = this
    const { look, first, box } = spot
    const element = partBox(part, look, { lit, first })
    const [left, top, width, height] = [x, y, box.width, box.height].map((value) => `${value}px`)
    Object.assign(element.style, { left, top, width, height })
    return element
  }
}

const spots = layer({
  above: true,
  class: 'folio-part-layer',
  update: ({ docChanged, viewportChanged, geometryChanged, transactions, startState, state }) =>
    startState.field(markedParts) !== state.field(markedParts) ||
    (state.field(markedParts).parts.length > 0 &&
      (docChanged ||
        viewportChanged ||
        geometryChanged ||
        transactions.some((tr) => tr.effects.some((effect) => effect.is(moved))))),
  markers(view) {
    const marked = view.state.field(markedParts)
    if (!marked.parts.length) return []
    const { scrollDOM, viewport } = view
    const page = scrollDOM.getBoundingClientRect()
    const [x, y] = [scrollDOM.scrollLeft - page.left, scrollDOM.scrollTop - page.top]
    const { spots } = view.state.facet(marking)!
    const words = wordsOfParts(marked, viewport.from, viewport.to)
    return marked.parts.flatMap((part) => {
      const at = words.find((words) => words.part === part)
      const found = spots?.(view, part, at) ?? []
      const start = at && !found.some(({ first }) => first) && view.coordsAtPos(at.from, 1)
      if (start) found.push({ box: new DOMRect(start.left, start.top), look: 'number', first: true })
      return found.map(
        (spot) => new Marker(part, spot, partKey(part) === marked.lit, spot.box.left + x, spot.box.top + y),
      )
    })
  },
})

// The mouse on a part lights it in the chat.
const lighting = EditorView.domEventHandlers({
  mousemove(event, view) {
    const { parts } = view.state.field(markedParts)
    if (!parts.length) return
    const words = (event.target as Element).closest<HTMLElement>('.folio-part')
    if (words) return lightInChat(words.dataset.part)
    const over = [...view.scrollDOM.querySelectorAll<HTMLElement>('.folio-part-layer > .is-frame')].findLast(
      (frame) => {
        const { left, top, right, bottom } = frame.getBoundingClientRect()
        const { clientX: x, clientY: y } = event
        return x >= left && x <= right && y >= top && y <= bottom
      },
    )
    lightInChat(over?.dataset.part)
  },
  mouseleave: () => lightInChat(),
})

const following = ViewPlugin.define((view) => {
  const stop = watchParts(() => view.dispatch({ effects: changed.of(null) }))
  // A picture that has loaded or a row of them that is scrolled has other places.
  const follow = () => {
    if (view.state.field(markedParts).parts.length) view.dispatch({ effects: moved.of(null) })
  }
  const options = { capture: true, passive: true }
  for (const type of ['load', 'scroll']) view.contentDOM.addEventListener(type, follow, options)
  return {
    destroy() {
      stop()
      for (const type of ['load', 'scroll']) view.contentDOM.removeEventListener(type, follow, options)
    },
  }
})

/** Marks parts in a text of an editor. */
export const partMarking = (how: Marking): Extension => [
  marking.of(how),
  markedParts,
  spots,
  lighting,
  following,
]
