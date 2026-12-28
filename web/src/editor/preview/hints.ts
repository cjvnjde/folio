import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import {
  Decoration,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
  type EditorView,
} from '@codemirror/view'
import { enclosing, isOwnBlock } from '../../markdown/nodes'
import { calloutAt } from '../marks/callouts'
import { formatting, inMessage } from '../text/presentation'

// Muted text on the caret's empty block, such as "Heading 1" on an empty
// heading, so a block whose markup is concealed still shows what it is. An
// empty line suggests the "/" commands.
export class Hint extends WidgetType {
  constructor(readonly text: string) {
    super()
  }
  override eq(other: Hint) {
    return other.text === this.text
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'folio-hint'
    span.setAttribute('aria-hidden', 'true')
    span.textContent = this.text
    return span
  }
  override ignoreEvent() {
    return false
  }
}

// The hint replaces the <br> that otherwise identifies a blank line.
const blank = Decoration.line({ class: 'folio-blank' })

export function lineHint(state: EditorState): { at: number; text: string } | null {
  const { main } = state.selection
  if (!state.facet(formatting) || state.selection.ranges.length > 1 || !main.empty || !state.doc.length)
    return null
  const line = state.doc.lineAt(main.head)
  if (main.head !== line.to) return null
  const own = (name: string) => isOwnBlock(name) || name === 'Frontmatter'
  if (enclosing(syntaxTree(state).resolveInner(line.from, 1), own)) return null
  const { text } = line
  let hint = ''
  const heading = /^(#{1,6})[ \t]+$/.exec(text)
  if (heading) hint = `Heading ${heading[1].length}`
  else if (/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+\[[ xX]?\][ \t]*$/.test(text)) hint = 'To-do'
  else if (/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+$/.test(text)) hint = 'List'
  else if (/^[ \t]*>[ \t]*$/.test(text) && text.includes(' ')) hint = calloutAt(state, line.to) ? '' : 'Quote'
  else if (/^[ \t]*$/.test(text) && !state.facet(inMessage)) hint = 'Write, or type / for commands'
  return hint ? { at: line.to, text: hint } : null
}

function build(view: EditorView): DecorationSet {
  const hint = view.hasFocus ? lineHint(view.state) : null
  if (!hint) return Decoration.none
  const widget = Decoration.widget({ widget: new Hint(hint.text), side: 1 }).range(hint.at)
  // An empty line keeps its height when the caret enters it.
  return Decoration.set(view.state.doc.lineAt(hint.at).length ? [widget] : [blank.range(hint.at), widget])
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
