import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { Decoration, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate, type EditorView } from '@codemirror/view'
import { formatting } from './format'
import { lazyLine } from './literal'

// Muted text on the caret's empty block, such as "Heading 1" on an empty
// heading, so a block whose markup is concealed still shows what it is. An
// empty line suggests the "/" commands.
class Hint extends WidgetType {
  constructor(readonly text: string) {
    super()
  }
  eq(other: Hint) {
    return other.text === this.text
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'folio-hint'
    span.setAttribute('aria-hidden', 'true')
    span.textContent = this.text
    return span
  }
  ignoreEvent() {
    return false
  }
}

const gap = Decoration.line({ class: 'folio-gap' })

const code = /^(?:FencedCode|CodeBlock|HTMLBlock|Frontmatter|DisplayMath|FrameBlock|FrameCode|Table)$/

export function lineHint(state: EditorState): { at: number; text: string; gap?: boolean } | null {
  const { main } = state.selection
  if (!state.facet(formatting) || state.selection.ranges.length > 1 || !main.empty || !state.doc.length)
    return null
  const line = state.doc.lineAt(main.head)
  if (main.head !== line.to) return null
  for (let node = syntaxTree(state).resolveInner(line.from, 1); node.parent; node = node.parent)
    if (code.test(node.name)) return null
  const { text } = line
  let hint = ''
  const heading = /^(#{1,6})[ \t]+$/.exec(text)
  if (heading) hint = `Heading ${heading[1].length}`
  else if (/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+\[[ xX]?\][ \t]*$/.test(text)) hint = 'To-do'
  else if (/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+$/.test(text)) hint = 'List'
  else if (/^[ \t]*>[ \t]*$/.test(text) && text.includes(' ')) hint = 'Quote'
  else if (/^[ \t]*$/.test(text)) hint = 'Write, or type / for commands'
  // Typing here starts a new paragraph after a blank line, so the caret
  // already sits where that text will go.
  return hint ? { at: line.to, text: hint, gap: lazyLine(state, line) } : null
}

function build(view: EditorView): DecorationSet {
  const hint = view.hasFocus ? lineHint(view.state) : null
  if (!hint) return Decoration.none
  const widget = Decoration.widget({ widget: new Hint(hint.text), side: 1 }).range(hint.at)
  return Decoration.set(hint.gap ? [gap.range(hint.at), widget] : [widget], true)
}

export const lineHints = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = build(view)
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.focusChanged ||
        update.startState.facet(formatting) !== update.state.facet(formatting)
      )
        this.decorations = build(update.view)
    }
  },
  { decorations: (plugin) => plugin.decorations },
)
