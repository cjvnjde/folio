import { StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'

// A place in the note for something that is not written yet, such as a picture that is
// being chosen or a recording that goes on.

class Slot extends WidgetType {
  readonly host: HTMLElement
  // Waiting for a file or the provider: stays where it is.
  busy = false
  private resize?: ResizeObserver
  constructor(
    private readonly height: number,
    /** Whether it has lines of its own, instead of being part of a line. */
    readonly block: boolean,
  ) {
    super()
    this.host = document.createElement(block ? 'div' : 'span')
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
    return this.block ? this.height : -1
  }
}

/**
 * A slot of about this height. It keeps what is pending out of Markdown, autosave and
 * undo history. Its position follows edits while the user writes elsewhere: the end of a
 * line, or for one inside a line, behind what is typed there.
 */
export function blockSlot(height: number) {
  const place = StateEffect.define<{ pos: number; widget: Slot } | null>()
  const field = StateField.define<{ pos: number; widget: Slot } | null>({
    create: () => null,
    update(slot, tr) {
      for (const effect of tr.effects) if (effect.is(place)) return effect.value
      if (!slot || !tr.docChanged) return slot
      const pos = tr.changes.mapPos(slot.pos, 1)
      return { ...slot, pos: slot.widget.block ? tr.newDoc.lineAt(pos).to : pos }
    },
    provide: (self) =>
      EditorView.decorations.from(self, (slot) =>
        slot
          ? Decoration.set(
              Decoration.widget({ widget: slot.widget, block: slot.widget.block, side: 1 }).range(slot.pos),
            )
          : Decoration.none,
      ),
  })
  return { field, place, make: (pos: number, block = true) => ({ pos, widget: new Slot(height, block) }) }
}
