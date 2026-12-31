import { acceptCompletion } from '@codemirror/autocomplete'
import { defaultKeymap, history } from '@codemirror/commands'
import { ensureSyntaxTree, syntaxHighlighting, syntaxTree } from '@codemirror/language'
import { EditorState, Prec, type StateCommand } from '@codemirror/state'
import { EditorView, keymap, tooltips } from '@codemirror/view'
import type { SyntaxNodeRef } from '@lezer/common'
import { classHighlighter } from '@lezer/highlight'
import { blankAt } from '../../markdown/blank'
import { cellLanguage } from '../../markdown/grammar'
import { editEquation } from '../equations/equationWidget'
import { blankClicks, filling } from '../insert/blanks'
import { wikiPicker } from '../marks/completions'
import { pastedAddress } from '../marks/linkEditor'
import { tagSuggestions } from '../marks/tagInput'
import { baseKeys } from '../parts/commandKeys'
import { caretPointFromCoords } from '../parts/caretPoint'
import { cellDrawing, openEquation, workspace } from '../text/presentation'
import { composition, followContext } from '../typing/composition'
import { typedSymbols, withFormatting } from '../typing/conversion'
import { cellRules } from '../typing/editingRules'
import { edgeTyping } from '../typing/input'
import { symbolKeys } from '../typing/writingKeys'
import type { EditorProps } from '../types'
import { markdownOffset } from './cellText'
import { asLine, cellValue } from './tableModel'
import { cellFields, cellPoint, preselected } from './tableSelection'
import { cellLabel, typeInto, type Target } from './tableSession'

type Cell = HTMLTableCellElement

// Where a click in the text of a cell puts the caret in its Markdown.
function caretAt(cell: Cell, event: MouseEvent, markdown: string) {
  const point = caretPointFromCoords(event.clientX, event.clientY)
  const place = point && cellPoint(point.node, point.offset)
  const inside = place && cell.contains(point.node)
  return cellValue([inside ? markdown.slice(0, markdownOffset(markdown, place, true)) : markdown], 0).length
}

// A click on a blank selects it, so that typing fills it in.
function blankIn(cell: Cell, event: MouseEvent, value: string) {
  const field = (event.target as Element).closest('.folio-field')
  if (!field) return
  const words = field.textContent
  let nth = [...cell.querySelectorAll('.folio-field')]
    .filter((one) => one.textContent === words)
    .indexOf(field)
  for (let at = value.indexOf('{{'); at >= 0; at = value.indexOf('{{', at + 1)) {
    const found = blankAt(value, at)
    if (found?.[1] === words && !nth--) return { caret: at, end: at + found[0].length }
  }
}

// The equation of the cell that was clicked, by its number. One with "$$" isn't part of the text.
function equationIn(cell: Cell, event: MouseEvent) {
  const formula = (event.target as Element).closest('.fr-inline')
  if (!formula) return
  const index = [...cell.querySelectorAll('.fr-inline')].indexOf(formula)
  return { equation: { index, point: { x: event.clientX, y: event.clientY } } }
}

/** The text of a cell, and what a click in it selects or opens there. */
export function clicked(cell: Cell, event: MouseEvent, row: string[]) {
  const edit = cellValue(row, cell.cellIndex)
  const place = blankIn(cell, event, edit) ?? { caret: caretAt(cell, event, row[cell.cellIndex] ?? '') }
  return { edit, ...place, ...equationIn(cell, event) }
}

function nodesOf(state: EditorState, test: (node: SyntaxNodeRef) => boolean) {
  const found: { from: number; to: number }[] = []
  const tree = ensureSyntaxTree(state, state.doc.length) ?? syntaxTree(state)
  tree.iterate({
    enter(node) {
      if (test(node)) found.push({ from: node.from, to: node.to })
    },
  })
  return found
}

// The pictures and files that a cell shows, by their Markdown.
function drawnIn(cell: Cell, state: EditorState) {
  const drawn = new Map<string, Element>()
  const shown = cell.querySelectorAll('.fr-embed:not(.fr-embed .fr-embed)')
  const nodes = nodesOf(state, ({ name }) => name === 'Image' || name === 'WikiEmbed')
  if (shown.length !== nodes.length) return drawn
  for (const [i, { from, to }] of nodes.entries()) {
    const copy = shown[i].cloneNode(true) as Element
    for (const tools of copy.querySelectorAll('.fr-block-tools')) tools.remove()
    drawn.set(state.sliceDoc(from, to), copy)
  }
  return drawn
}

// Enter and Escape are for the table, and nothing here makes a second line.
const oneLine = EditorState.transactionFilter.of((tr) => (tr.docChanged && tr.newDoc.lines > 1 ? [] : tr))
const keys = defaultKeymap.filter(({ key }) => !key || !/(?:Enter|Escape)$/.test(key))

const writing = [
  cellLanguage,
  syntaxHighlighting(classHighlighter),
  history(),
  filling,
  blankClicks,
  symbolKeys,
  edgeTyping,
  typedSymbols,
  cellRules,
  composition,
  oneLine,
  baseKeys(keys),
  EditorView.lineWrapping,
  EditorView.clipboardInputFilter.of(asLine),
  EditorView.domEventHandlers({
    paste(event, view) {
      const text = event.clipboardData?.getData('text/plain')
      if (!text?.includes('\n')) return false
      // An address in it would become a link in two lines, which a cell can't have.
      view.dispatch({
        ...view.state.replaceSelection(asLine(text)),
        userEvent: 'input.paste',
        scrollIntoView: true,
      })
      return true
    },
  }),
  pastedAddress,
]

// The files and tags that the note offers, but not the "/" commands: they add blocks.
const suggestions = (props: () => EditorProps) => [
  wikiPicker(props, [tagSuggestions(props)]),
  Prec.highest(keymap.of([{ key: 'Tab', run: acceptCompletion }])),
]

/**
 * Shows an editor over a cell, so that a click never changes the column widths. It is written
 * like the text of the note, and shows as much Markdown as that does.
 * `target` follows what is typed, and `typed` gets the text each time. `formatted` gets the text
 * from before the words that are selected got a format.
 */
export function cellEditor(
  cell: Cell,
  note: EditorView,
  target: Target,
  original: string,
  { typed, formatted }: { typed: (text: string) => void; formatted: (before: string) => void },
) {
  const doc = asLine(target.edit!)
  const inside = (pos: number) => Math.min(pos, doc.length)
  function selection({ caret, end, selectText }: Target) {
    if (end) return { anchor: inside(caret!), head: inside(end) }
    if (selectText) return { anchor: 0, head: doc.length }
    return { anchor: inside(caret ?? doc.length) }
  }
  const props = () => note.state.facet(workspace)!.props()
  const drawn = drawnIn(cell, EditorState.create({ doc, extensions: cellLanguage }))
  const host = document.createElement('div')
  host.className = 'fr-cell-editor'
  // The table would cut off a menu or a toolbar in it.
  const menus = note.dom.appendChild(document.createElement('div'))
  const editor = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: doc !== original ? original : doc,
      selection: doc !== original ? undefined : selection(target),
      extensions: [
        writing,
        suggestions(props),
        tooltips({ parent: menus }),
        note.state.facet(cellDrawing).map((draw) => draw({ note, drawn })),
        EditorView.contentAttributes.of({
          'aria-label': cellLabel(target),
          autocapitalize: 'sentences',
          autocorrect: 'on',
          spellcheck: String(props().spelling !== 'off'),
        }),
        EditorView.updateListener.of((update) => {
          const { docChanged, selectionSet, heightChanged, startState, state } = update
          const text = state.doc.toString()
          if (docChanged) typed(text)
          if (docChanged || selectionSet) {
            typeInto(target, text, state.selection.main.head)
            field.dispatchEvent(new Event('select', { bubbles: true }))
          }
          if (docChanged || selectionSet || heightChanged) fit()
          const isFormat = update.transactions.some((tr) => tr.docChanged && tr.isUserEvent('input.format'))
          if (isFormat && !state.selection.main.empty) formatted(startState.doc.toString())
        }),
      ],
    }),
    dispatchTransactions: (transactions, view) => view.update(withFormatting(transactions)),
  })
  const field = editor.contentDOM
  followContext(editor)
  cellFields.set(field, editor)
  const text = () => editor.state.doc.toString()

  // Lets the row grow with the lines of the text.
  function fit() {
    cell.style.height = ''
    const available = editor.scrollDOM.clientHeight
    if (field.scrollHeight > available + 1)
      cell.style.height = `min(${field.scrollHeight + cell.offsetHeight - available}px, 50dvh)`
  }

  if (doc !== original) {
    editor.dispatch({
      changes: { from: 0, to: original.length, insert: doc },
      selection: selection(target),
      userEvent: 'input',
    })
  }
  if (target.selectText || target.end) {
    preselected.add(field)
    const release = () => preselected.delete(field)
    field.addEventListener('keydown', release, { once: true })
    field.addEventListener('pointerdown', release, { once: true })
  }
  cell.append(host)
  fit()
  field.focus({ preventScroll: true })
  const { equation } = target
  if (equation) {
    // Only the click opens it, and not the table when it is drawn again.
    target.equation = undefined
    const isInline = ({ name, from }: SyntaxNodeRef) =>
      name === 'InlineMath' && editor.state.sliceDoc(from, from + 2) !== '$$'
    const span = nodesOf(editor.state, isInline)[equation.index]
    if (span && !props().revealMarkup) editEquation(editor, span, equation.point)
  }
  return {
    /** What has the focus while the text is written. */
    field,
    /** Has its menus and its toolbar, elsewhere in the note. */
    menus,
    get text() {
      return text()
    },
    /** Measures the text again, after the column got another width. */
    fit,
    /** Whether the text differs from the one in the note. */
    get changed() {
      return text() !== original
    },
    /** The note has the text by now. */
    saved() {
      original = text()
    },
    /** Whether an equation of the cell is open. */
    get inEquation() {
      return !!editor.state.facet(openEquation)
    },
    run: (command: StateCommand) => command(editor),
    close() {
      cell.style.height = ''
      editor.destroy()
      host.remove()
      menus.remove()
    },
  }
}
export type CellEditor = ReturnType<typeof cellEditor>
