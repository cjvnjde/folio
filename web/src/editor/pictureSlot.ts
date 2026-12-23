import { isolateHistory } from '@codemirror/commands'
import { StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import { mediaPad, placeMedia } from './input'
import { insertionPoint, putBlock } from './newBlock'

// The place in the note where a new picture is chosen, linked or generated.

class Slot extends WidgetType {
  readonly host = document.createElement('div')
  // Waiting for a file or the provider: stays where it is.
  busy = false
  private resize?: ResizeObserver
  toDOM(view: EditorView) {
    this.resize = new ResizeObserver(() => view.requestMeasure())
    this.resize.observe(this.host)
    return this.host
  }
  override destroy() {
    this.resize?.disconnect()
  }
  override get estimatedHeight() {
    return 400
  }
}

const place = StateEffect.define<{ pos: number; widget: Slot } | null>()
// Keep a pending upload out of Markdown, autosave and undo history. Its position
// follows edits while the user writes elsewhere or waits for the provider.
export const imageSlot = StateField.define<{ pos: number; widget: Slot } | null>({
  create: () => null,
  update(slot, tr) {
    for (const effect of tr.effects) if (effect.is(place)) return effect.value
    if (!slot || !tr.docChanged) return slot
    const pos = tr.newDoc.lineAt(tr.changes.mapPos(slot.pos, 1)).to
    return { ...slot, pos }
  },
  provide: (field) =>
    EditorView.decorations.from(field, (slot) =>
      slot
        ? Decoration.set(Decoration.widget({ widget: slot.widget, block: true, side: 1 }).range(slot.pos))
        : Decoration.none,
    ),
})

// Returns the element to fill, or nothing while an earlier picture is on its way.
export function showImage(view: EditorView) {
  const pending = view.state.field(imageSlot)
  const slot = pending?.widget.busy ? pending : { pos: insertionPoint(view.state), widget: new Slot() }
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
