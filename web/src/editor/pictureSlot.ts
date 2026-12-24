import { isolateHistory } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import { mediaPad, placeMedia } from './input'
import { insertionPoint, putBlock } from './newBlock'
import { blockSlot } from './slot'

// The place in the note where a new picture is chosen, linked or generated.

const { field, place, make } = blockSlot(400)
export const imageSlot = field

// Returns the element to fill, or nothing while an earlier picture is on its way.
export function showImage(view: EditorView) {
  const pending = view.state.field(imageSlot)
  const slot = pending?.widget.busy ? pending : make(insertionPoint(view.state))
  view.dispatch({ effects: [place.of(slot), EditorView.scrollIntoView(slot.pos, { y: 'center' })] })
  return slot === pending ? undefined : slot.widget.host
}

export function dropImage(view: EditorView, focus = true) {
  view.dispatch({ effects: place.of(null) })
  if (focus) view.focus()
}

// Puts attached pictures where their slot is, unless the slot was closed.
export function fillImage(view: EditorView, links: string) {
  const { state } = view
  const slot = state.field(imageSlot)
  if (!slot || !view.dom.isConnected) return
  // A picture placed in a list stays inside its item, on its own line.
  const pad = state.doc.lineAt(slot.pos).length ? mediaPad(state, slot.pos) : ''
  if (!pad || pad.trim()) {
    putBlock(view, slot.pos, links, undefined, [place.of(null)])
    return
  }
  const placed = placeMedia(state, slot.pos, slot.pos, links)
  view.dispatch({
    changes: placed.changes,
    effects: place.of(null),
    selection: { anchor: placed.anchor },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.insert',
    scrollIntoView: true,
  })
  view.focus()
}
