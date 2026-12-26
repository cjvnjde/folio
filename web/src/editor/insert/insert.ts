import { isolateHistory } from '@codemirror/commands'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { isOwnBlock, isRaw } from '../../markdown/nodes'
import { isCalloutType, type CalloutType } from '../marks/callouts'
import { hiddenAt, pastPrefix } from '../typing/edges'
import { leaveEquation, missing } from '../equations/equation'
import { setOpen } from '../folding/folds'
import { insertFootnote } from '../marks/footnoteBox'
import { formatSelection } from '../typing/format'
import { insertionPoint, putBlock } from '../text/newBlock'
import { insertChart } from '../charts/newChart'
import { editDiagram } from '../diagrams/openDiagram'
import { editView } from '../render/openView'
import { formatting } from '../text/presentation'
import { revealBlock } from '../text/reveal'
import { treeTo } from '../text/syntax'

export const newTable = '| Column 1 | Column 2 |\n| --- | --- |\n|  |  |'
const templates = {
  view: [
    '```folio-view\nsource: notes\nlayout: table\ncolumns: [note, status, tags]\nsort: note\n```',
    undefined,
  ],
  table: [newTable, undefined],
  code: ['```\n\n```', ''],
  flowchart: ['```mermaid\nflowchart LR\n  A --> B\n```', 'A --> B'],
  sequence: [
    '```mermaid\nsequenceDiagram\n  participant A as First\n  participant B as Second\n```',
    'First',
  ],
  html: ['```html-embed\n<p>Hello</p>\n```', 'Hello'],
  math: [`$$\n${missing}\n$$`, missing],
  divider: ['---', undefined],
} as const
const details = '<details><summary>'

// A new block starts open, with the caret in its title.
function insertDetails(view: EditorView) {
  putBlock(view, insertionPoint(view.state), details + '</summary>\n\n\n\n</details>', details.length)
  const line = view.state.selection.main.head - details.length
  view.dispatch({ effects: setOpen.of({ line, open: true }) })
}

// The caret starts in the title. Where the Markdown shows, it starts in the text.
function insertCallout(view: EditorView, type: CalloutType) {
  const { state } = view
  const mark = `> [!${type.toUpperCase()}]`,
    text = mark + '\n> '
  putBlock(view, insertionPoint(state), text, (state.facet(formatting) ? mark : text).length)
}

// The selected words as LaTeX, without the backslashes that Live Preview hides.
// Empty when nothing is selected, or when the words hold other Markdown.
function selectedFormula(state: EditorState, from: number, to: number) {
  let text = state.sliceDoc(from, to)
  let plain = !/[$\n]/.test(text)
  const escapes: number[] = []
  treeTo(state, to).iterate({
    from,
    to,
    enter(node) {
      if (node.from >= to || node.to <= from) return
      if (node.name === 'Escape' && node.from >= from) escapes.unshift(node.from - from)
      else if (node.from > from || node.to < to) plain = false
    },
  })
  if (!plain) return ''
  if (state.facet(formatting)) for (const at of escapes) text = text.slice(0, at) + text.slice(at + 1)
  return text.trim()
}

// Goes into the text at the caret, open for editing, or replaces the selected
// words. In a block that shows its text as written, it goes below the block.
function insertEquation(view: EditorView) {
  leaveEquation(view)
  const { state } = view,
    { main } = state.selection
  let to = pastPrefix(state, main.to)
  let formula = selectedFormula(state, main.from, main.to)
  for (let node: SyntaxNode | null = treeTo(state, to).resolveInner(to, -1); node; node = node.parent) {
    const { name } = node
    if (isOwnBlock(name) || name === 'Frontmatter' || name === 'CommentBlock')
      return putBlock(view, state.doc.lineAt(node.to).to, `$${missing}$`, missing)
    const span = isRaw(name) || name === 'Link' || name === 'Image' || name === 'Footnote'
    if (!span || node.from >= to || to >= node.to) continue
    to = node.to
    formula = ''
  }
  if (hiddenAt(state, to, 'to') || hiddenAt(state, to, 'from'))
    return putBlock(view, insertionPoint(state), `$${missing}$`, missing)
  const from = formula ? main.from : to
  // A dollar sign or a digit right beside it would change what `$` means.
  const before = /[$\\]/.test(state.sliceDoc(Math.max(0, from - 1), from)) ? ' ' : '',
    after = /[$\d]/.test(state.sliceDoc(to, to + 1)) ? ' ' : ''
  const start = from + before.length + 1
  view.dispatch({
    changes: { from, to, insert: `${before}$${formula || missing}$${after}` },
    selection: formula
      ? { anchor: start + formula.length + 1 }
      : { anchor: start, head: start + missing.length },
    effects: formula ? undefined : revealBlock.of(start),
    annotations: isolateHistory.of('full'),
    userEvent: 'input.insert',
    scrollIntoView: true,
  })
  view.focus()
}

export function insertBlock(
  view: EditorView,
  kind:
    | keyof typeof templates
    | CalloutType
    | 'callout'
    | 'chart'
    | 'details'
    | 'equation'
    | 'footnote'
    | 'inlineCode',
) {
  if (kind === 'equation') return insertEquation(view)
  if (kind === 'footnote') return insertFootnote(view)
  if (kind === 'inlineCode') {
    view.dispatch(formatSelection(view.state, 'code'))
    view.focus()
    return
  }
  if (kind === 'details') return insertDetails(view)
  if (kind === 'callout') return insertCallout(view, 'note')
  if (isCalloutType(kind)) return insertCallout(view, kind)
  if (kind === 'chart') return insertChart(view)
  const [text, select] = templates[kind]
  // These open for editing in Live Preview, without their Markdown.
  const isDiagram = kind === 'flowchart' || kind === 'sequence'
  const opens = (kind === 'view' || isDiagram) && !!view.state.facet(formatting)
  const start = putBlock(view, insertionPoint(view.state), text, opens ? undefined : select)
  const span = { from: start, to: start + text.length }
  if (opens && kind === 'view') editView(view, span)
  else if (opens) editDiagram(view, span, { isNew: true })
  return start
}
