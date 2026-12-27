import { isolateHistory } from '@codemirror/commands'
import type { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import type { NewPicture } from '../../api'
import { buffer } from '../text/buffer'
import { mediaPad, placeMedia } from '../typing/input'
import { quoteMarks } from '../text/lists'
import { picturePoint, putBlock, roomFor } from '../text/newBlock'
import { blockSlot } from '../text/slot'

// The place in the note where a new picture is chosen, linked or generated.

const { field, place, make } = blockSlot(400)
export const imageSlot = field

// Returns the element to fill, or nothing while an earlier picture is on its way.
export function showImage(view: EditorView) {
  const { state } = view
  const pending = state.field(imageSlot)
  const pos = picturePoint(state)
  const quoted = !!quoteMarks(state.doc.lineAt(pos).text)
  const slot = pending?.widget.busy ? pending : make(pos, !quoted)
  view.dispatch({ effects: [place.of(slot), EditorView.scrollIntoView(slot.pos, { y: 'center' })] })
  return slot === pending ? undefined : slot.widget.host
}

export function dropImage(view: EditorView, focus = true) {
  view.dispatch({ effects: place.of(null) })
  if (focus) view.focus()
}

// What goes into the text for some pictures, or nothing for a block of its own: a
// picture placed in a list or a quote stays inside of it, on its own line.
function placed(state: EditorState, pos: number, links: string) {
  const pad = state.doc.lineAt(pos).length ? mediaPad(state, pos) : ''
  if (pad) return placeMedia(state, pos, pos, links)
}

/** Where the text of the file gets the picture of the slot, for the server to put it there. */
export function imagePlace({ state }: EditorView): Omit<NewPicture, 'format'> | undefined {
  const pos = state.field(imageSlot)?.pos
  if (pos === undefined) return
  const file = state.field(buffer)
  const link = '![]()'
  const inside = placed(state, pos, link)?.changes
  const { prefix, suffix } = roomFor(state, pos)
  const { from, to, insert } = inside ?? { from: pos, to: pos, insert: prefix + link + suffix }
  const [before, after] = insert.split(link).map((around) => around.replaceAll('\n', file.newline))
  return { from: file.raw(from), to: file.raw(to), before, after }
}

/** Puts pictures where their slot is, unless the slot was closed. */
export function fillImage(view: EditorView, links: string) {
  const { state } = view
  const slot = state.field(imageSlot)
  if (!slot || !view.dom.isConnected) return
  const inside = placed(state, slot.pos, links)
  if (!inside) {
    putBlock(view, slot.pos, links, undefined, [place.of(null)])
    return
  }
  view.dispatch({
    changes: inside.changes,
    effects: place.of(null),
    selection: { anchor: inside.anchor },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.insert',
    scrollIntoView: true,
  })
  view.focus()
}
