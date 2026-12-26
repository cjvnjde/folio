import {
  BlockType,
  Decoration,
  highlightSpecialChars,
  highlightWhitespace,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from '@codemirror/view'

class LineEnd extends WidgetType {
  override eq() {
    return true
  }
  toDOM() {
    const mark = document.createElement('span')
    mark.className = 'folio-line-end'
    mark.setAttribute('aria-hidden', 'true')
    return mark
  }
  override ignoreEvent() {
    return false
  }
}
// After the hint on an empty line, which is part of that line.
const lineEnd = Decoration.widget({ widget: new LineEnd(), side: 2 }),
  // The mark replaces the <br> that otherwise identifies a blank line.
  blank = Decoration.line({ class: 'folio-blank' })

// Mark every line break after a text line in view. Rendered blocks and the
// end of the document have none.
function ends(view: EditorView) {
  const length = view.state.doc.length
  const marks = []
  for (const block of view.viewportLineBlocks)
    if (block.type === BlockType.Text && block.to < length) {
      if (block.from === block.to) marks.push(blank.range(block.from))
      marks.push(lineEnd.range(block.to))
    }
  return Decoration.set(marks)
}

const lineEnds = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = ends(view)
    }
    update(update: ViewUpdate) {
      if (update.transactions.length || update.viewportChanged) this.decorations = ends(update.view)
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

// Spaces, tabs, line breaks, and characters that print nothing such as
// zero-width and non-breaking spaces.
export const invisibles = (show: boolean) =>
  show ? [highlightWhitespace(), highlightSpecialChars({ addSpecialChars: /\u00a0/ }), lineEnds] : []
