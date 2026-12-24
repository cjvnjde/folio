import { syntaxTree } from '@codemirror/language'
import { Prec, type Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { isRaw } from '../markdown/nodes'

const off = { attributes: { spellcheck: 'false' } }
const uncheckedLine = Decoration.line(off)
const unchecked = Decoration.mark(off)

// What is no language in the text that shows: code, addresses, equations, HTML, tags
// and properties.
function uncheckedParts({ state, visibleRanges }: EditorView) {
  const parts: Range<Decoration>[] = []
  for (const range of visibleRanges)
    syntaxTree(state).iterate({
      ...range,
      enter({ type, from, to }) {
        if (!isRaw(type.name) && type.name !== 'Tag') return
        const start = Math.max(from, range.from),
          end = Math.min(to, range.to)
        if (type.is('Block'))
          for (let at = start; at <= end; at = state.doc.lineAt(at).to + 1)
            parts.push(uncheckedLine.range(state.doc.lineAt(at).from))
        else if (start < end) parts.push(unchecked.range(start, end))
        return false
      },
    })
  return Decoration.set(parts, true)
}

const uncheckedText = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = uncheckedParts(view)
    }
    update({ docChanged, viewportChanged, startState, state, view }: ViewUpdate) {
      if (docChanged || viewportChanged || syntaxTree(startState) !== syntaxTree(state))
        this.decorations = uncheckedParts(view)
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

/** Lets the browser check the spelling of what is written, but not of code and the like. */
export const spelling = [
  EditorView.contentAttributes.of({ spellcheck: 'true' }),
  // Inside the marks of the preview, which stay in their places.
  Prec.high(uncheckedText),
]
