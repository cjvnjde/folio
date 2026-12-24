import { StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'

// A place in the note for something that is not written yet, such as a picture that is
// being chosen or a recording that goes on.

class Slot extends WidgetType {
  readonly host = document.createElement('div')
  // Waiting for a file or the provider: stays where it is.
  busy = false
  private resize?: ResizeObserver
  constructor(private readonly height: number) {
    super()
  }
  toDOM(view: EditorView) {
    this.resize = new ResizeObserver(() => view.requestMeasure())
    this.resize.observe(this.host)
    return this.host
  }
  override destroy() {
    this.resize?.disconnect()
  }
  override get estimatedHeight() {
    return this.height
  }
}

/**
 * A slot of about this height. It keeps what is pending out of Markdown, autosave and
 * undo history. Its position, the end of a line, follows edits while the user writes
 * elsewhere.
 */
export function blockSlot(height: number) {
  const place = StateEffect.define<{ pos: number; widget: Slot } | null>()
  const field = StateField.define<{ pos: number; widget: Slot } | null>({
    create: () => null,
    update(slot, tr) {
      for (const effect of tr.effects) if (effect.is(place)) return effect.value
      if (!slot || !tr.docChanged) return slot
      const pos = tr.newDoc.lineAt(tr.changes.mapPos(slot.pos, 1)).to
      return { ...slot, pos }
    },
    provide: (self) =>
      EditorView.decorations.from(self, (slot) =>
        slot
          ? Decoration.set(Decoration.widget({ widget: slot.widget, block: true, side: 1 }).range(slot.pos))
          : Decoration.none,
      ),
  })
  return { field, place, make: (pos: number) => ({ pos, widget: new Slot(height) }) }
}
