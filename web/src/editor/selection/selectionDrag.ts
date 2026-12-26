import { syntaxTree } from '@codemirror/language'
import { StateEffect, StateField, type EditorState } from '@codemirror/state'
import { EditorView, keymap, layer, RectangleMarker, ViewPlugin, type Command } from '@codemirror/view'
import { enclosing } from '../../markdown/nodes'
import { carry, markPlace, placer } from './carry'
import { moveSizes } from '../render/layout'
import {
  draggedRows,
  moveRows,
  selectedRows,
  stepPlace,
  type Move,
  type Place,
  type Rows,
} from './moveBlocks'
import { formatting, takenBlocks } from '../text/presentation'
import { takenBoxes } from './selectionTint'

// Moves the selected blocks: with the pointer, which can take hold of the selection anywhere,
// and with the arrow keys. moveBlocks.ts has the rules for the text.

/** Makes a move, and keeps the sizes of the blocks in it. */
export function applyMove(view: EditorView, { first, last }: Rows, { specs, map }: Move) {
  const { doc } = view.state
  const [edit, ...numbers] = specs
  const sizes = moveSizes(view, { from: doc.line(first).from, to: doc.line(last).to }, map)
  view.dispatch(edit, { effects: sizes, sequential: true }, ...numbers)
}

// The lines that are being carried look pale meanwhile.
const carried = StateEffect.define<boolean>()
const carrying = StateField.define({
  create: () => false,
  update: (value, tr) => tr.effects.reduce((now, effect) => (effect.is(carried) ? effect.value : now), value),
})
const veil = layer({
  above: true,
  class: 'folio-veil-layer',
  update: ({ startState, state, docChanged }) =>
    docChanged || startState.field(carrying) !== state.field(carrying),
  markers(view) {
    const { state, scrollDOM, documentTop } = view
    const rows = state.field(carrying) && selectedRows(state)
    if (!rows) return []
    const { top } = view.lineBlockAt(state.doc.line(rows.first).from),
      { bottom } = view.lineBlockAt(state.doc.line(rows.last).to)
    const page = documentTop - scrollDOM.getBoundingClientRect().top + scrollDOM.scrollTop
    return [new RectangleMarker('folio-veil', 0, page + top, scrollDOM.clientWidth, bottom - top)]
  },
})

const inside = ({ clientX: x, clientY: y }: MouseEvent, { left, right, top, bottom }: DOMRect) =>
  x >= left && x <= right && y >= top && y <= bottom

function onSelection(view: EditorView, event: MouseEvent) {
  if (takenBoxes(view).some(({ box }) => inside(event, box))) return true
  const selection = document.activeElement === view.contentDOM && window.getSelection()
  if (!selection || !selection.rangeCount) return false
  return [...selection.getRangeAt(0).getClientRects()].some((box) => inside(event, box))
}

// These do something of their own with a press.
const controls =
  'button, summary, input, select, textarea, audio, video, [role="slider"], [role="separator"], .fr-handles, .fr-column-resize'

const drag = ViewPlugin.define((view) => {
  const { contentDOM } = view
  const events = new AbortController()
  const options = { signal: events.signal, capture: true }
  let again = false

  // A click on the selection has the same effect as elsewhere. It comes this late because the
  // press could have become a drag.
  function pressAgain(target: Element, detail: number, event: PointerEvent) {
    const { selection } = view.state
    const { clientX, clientY, pointerId, pointerType } = event
    const press = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: event.view,
      buttons: 1,
      clientX,
      clientY,
    }
    again = true
    target.dispatchEvent(
      new PointerEvent('pointerdown', { ...press, pointerId, pointerType, isPrimary: true }),
    )
    target.dispatchEvent(new MouseEvent('mousedown', { ...press, detail }))
    again = false
    // The browser itself puts no caret beside a block after such a press.
    setTimeout(() => {
      if (view.state.selection !== selection || !contentDOM.contains(target)) return
      const anchor = view.posAtCoords({ x: clientX, y: clientY }, false)
      view.dispatch({ selection: { anchor }, userEvent: 'select.pointer' })
      view.focus()
    })
  }

  contentDOM.addEventListener(
    'pointerdown',
    (event) => {
      const { state } = view
      const target = event.target as Element
      if (again || event.button !== 0 || !event.isPrimary || event.pointerType === 'touch') return
      if (event.shiftKey || event.ctrlKey || event.metaKey || state.readOnly || !state.facet(formatting))
        return
      if (state.selection.main.empty || target.closest(controls)) return
      // A picture that is selected alone can also go beside another one. See mediaDrag.ts.
      if (target.closest('.fr-picture') && !state.facet(takenBlocks).length) return
      if (!draggedRows(state) || !onSelection(view, event)) return
      event.stopPropagation()
      let detail = 1
      let place: Place | null = null
      const rows = () => draggedRows(view.state)
      const places = placer(view, rows)
      const stop = carry(view, event, {
        start: () => view.dispatch({ effects: carried.of(true) }),
        over(_x, y) {
          place = places.at(y)
          return place && markPlace(view, place)
        },
        end(drop) {
          places.stop()
          view.dispatch({ effects: carried.of(false) })
          const own = rows()
          if (drop && place && own) applyMove(view, own, moveRows(view.state, own, place, 'move.drop'))
          view.focus()
        },
        click: (up) => pressAgain(target, detail, up),
      })
      contentDOM.addEventListener(
        'mousedown',
        (press) => {
          // The second press of a double click selects.
          if (press.detail > 1) return stop()
          detail = press.detail
          press.preventDefault()
          press.stopPropagation()
        },
        { ...options, once: true },
      )
    },
    options,
  )
  return { destroy: () => events.abort() }
})

// Whether the caret or the selection is in the text of a code block, where lines move on their
// own, and whether there is another line to change places with.
function inCode(state: EditorState, down: boolean) {
  const { from, to } = state.selection.main
  const { doc } = state
  const code = enclosing(syntaxTree(state).resolveInner(from, 1), (name) =>
    /^(?:FencedCode|CodeBlock)$/.test(name),
  )
  if (!code || to > code.to || (from <= code.from && to >= code.to)) return null
  const fence = code.name === 'FencedCode' ? 1 : 0
  const first = doc.lineAt(code.from).number + fence,
    last = doc.lineAt(code.to).number - fence
  return { free: down ? doc.lineAt(to).number < last : doc.lineAt(from).number > first }
}

const step =
  (down: boolean): Command =>
  (view) => {
    const { state } = view
    if (!state.facet(formatting) || state.readOnly || state.selection.ranges.length > 1) return false
    const code = inCode(state, down)
    if (code) return !code.free
    const rows = selectedRows(state)
    const place = rows && stepPlace(state, rows, down)
    if (place) applyMove(view, rows, moveRows(state, rows, place, 'move.block'))
    return true
  }

export const selectionDrag = [
  carrying,
  veil,
  drag,
  keymap.of([
    { key: 'Alt-ArrowUp', run: step(false) },
    { key: 'Alt-ArrowDown', run: step(true) },
  ]),
]
