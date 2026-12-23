import { EditorState, StateEffect, StateField, type Text } from '@codemirror/state'
import { keymap, showTooltip, type EditorView, type Tooltip } from '@codemirror/view'
import type { Span } from './gallery'
import { openEquation } from './presentation'
import { revealBlock } from './reveal'
import type { Filtered } from './transactions'

// An equation in the note is LaTeX between dollar signs. In Live Preview it is
// edited as a formula in its place (see equationEditor.ts). Its Markdown follows
// every edit, and these rules keep it whole.

/** What a part that is still missing is called in the note. It shows as an empty box. */
export const missing = '\\square'
const boxes = /\\square(?![a-zA-Z])/g

export interface Equation extends Span {
  /** Where its LaTeX is in the note, and what it is. */
  source: string
  /** Larger and on its own, `$$x$$`, and not part of a sentence. */
  display: boolean
  /** Whether its dollar signs have lines of their own. */
  fenced: boolean
}

/** Reads the Markdown between two positions as an equation. */
export function equationAt(doc: Text, { from, to }: Span): Equation | null {
  if (doc.sliceString(from, from + 1) !== '$') return null
  const text = doc.sliceString(from, to).trimEnd()
  const marks = text.startsWith('$$') ? '$$' : '$'
  if (text.length <= 2 * marks.length || !text.endsWith(marks)) return null
  const inner = text.slice(marks.length, -marks.length)
  const source = inner.trim()
  const start = from + marks.length + inner.length - inner.trimStart().length
  const display = marks === '$$'
  return {
    from: start,
    to: start + source.length,
    source,
    display,
    fenced: display && /^[ \t]*\n/.test(inner),
  }
}

export const hasGap = (source: string) => source.search(boxes) >= 0

/** Whether nothing has been written in an equation, apart from empty boxes. */
export const isBlank = (source: string) => !source.replace(boxes, '').replace(/[{}\s^_]/g, '')

// LaTeX that can't end the equation early. Dollar signs do, and so does a line
// break in a sentence. An unfinished command would take the closing dollar sign.
function contained(latex: string, { display, fenced }: Equation) {
  let text = latex.trim().replace(/^(\$\$?)([^]*)\1$/, '$2')
  if (fenced) text = text.replace(/^\$\$\s*$/gm, '')
  else
    text = text
      .replace(/(?<!\\)%.*$/gm, '')
      .replace(/\s*\n\s*/g, ' ')
      .replace(/\\[^]|\$/g, (part) => (!part.endsWith('$') ? part : display ? '\\text{\\textdollar}' : '\\$'))
  text = text.trim()
  while (/(?<!\\)(?:\\\\)*\\$/.test(text)) text = text.slice(0, -1).trimEnd()
  return text || missing
}

/** The change that gives an equation this LaTeX, unless it has it already. */
export function rewrite(doc: Text, span: Span, latex: string) {
  const equation = equationAt(doc, span)
  if (!equation) return null
  const { from, to, source, fenced } = equation
  const text = contained(latex, equation)
  if (text === source) return null
  // Between two fences without a line there is only the end of the first one.
  return { from, to, insert: fenced && !source ? text + '\n' : text, source: text }
}

/** Closes the open equation and puts the caret beside it, or on the next line. */
export function leaveEquation(view: EditorView, before = false) {
  const { state } = view
  const open = state.facet(openEquation)
  if (!open) return false
  const { doc } = state
  let anchor = before ? open.from : open.to
  const alone = doc.lineAt(open.from).from === open.from && doc.lineAt(open.to).to === open.to
  if (alone && doc.sliceString(open.from, open.from + 2) === '$$')
    anchor = before ? Math.max(0, anchor - 1) : Math.min(doc.length, anchor + 1)
  view.dispatch({
    selection: { anchor },
    effects: revealBlock.of(null),
    userEvent: 'select',
    scrollIntoView: true,
  })
  return true
}

// An equation that was left without anything in it goes away.
const dropBlank = EditorState.transactionFilter.of((tr): Filtered => {
  const open = tr.startState.facet(openEquation)
  if (!open || tr.docChanged) return tr
  const reveals = tr.effects.some((effect) => effect.is(revealBlock))
  const head = tr.selection?.main.head
  if (!reveals && (head === undefined || (head >= open.from && head <= open.to))) return tr
  const { doc } = tr.startState
  const equation = equationAt(doc, open)
  if (!equation || !isBlank(equation.source)) return tr
  let { from, to } = open
  const first = doc.lineAt(from),
    last = doc.lineAt(to)
  const alone = first.from === from && last.to === to && last.number < doc.lines
  // A block has an empty line on each side. Without it one is enough.
  if (equation.display && alone && !doc.line(last.number + 1).length) {
    if (first.number === 1) ++to
    else if (!doc.line(first.number - 1).length) {
      --from
      ++to
    }
  }
  return [
    tr,
    {
      changes: { from, to },
      effects: reveals ? undefined : revealBlock.of(null),
      sequential: true,
    },
  ]
})

/** Shows the toolbar of the open equation. */
export const showTools = StateEffect.define<Tooltip>()
const tools = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(showTools)) value = effect.value
    const open = value && tr.state.facet(openEquation)
    if (!open) return null
    return value!.pos === open.from ? value : { ...value!, pos: open.from }
  },
  provide: (field) => showTooltip.from(field),
})

export const equations = [
  dropBlank,
  tools,
  keymap.of([{ key: 'Escape', run: (view) => leaveEquation(view) }]),
]
