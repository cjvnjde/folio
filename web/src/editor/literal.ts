import { syntaxTree, ensureSyntaxTree } from '@codemirror/language'
import {
  ChangeSet,
  EditorSelection,
  EditorState,
  Transaction,
  type Line,
  type Text,
  type TransactionSpec,
} from '@codemirror/state'
import { TreeFragment, type ChangedRange, type Input, type SyntaxNode, type Tree } from '@lezer/common'
import { formatting, stylePending } from './format'
import { markdownSupport } from './markdown'

// Live Preview formats text with the "/" menu and the toolbar, not with
// Markdown typed as text. A "#", "- ", "1." or "**" typed there stays a
// visible character: the editor stores it escaped, and the preview hides the
// backslash. Source mode keeps plain Markdown.

// Markers that make a whole line a block: one escaped character undoes them.
const blockMarks = new Set([
  'HeaderMark',
  'ListMark',
  'QuoteMark',
  'HorizontalRule',
  'TaskMarker',
  'TaskShorthand',
])
// Inline delimiters come in pairs. Each of their characters is escaped, so
// neither half can pair with another one later.
const inlineMarks = new Set(['EmphasisMark', 'StrikethroughMark', 'HighlightMark'])
// Spans whose text is taken as written, where a backslash would show or
// change a target.
const raw =
  /^(?:InlineCode|FencedCode|CodeBlock|FrameBlock|FrameCode|Frontmatter|Comment|CommentBlock|NoteComment|HTMLBlock|HTMLTag|URL|Autolink|Wiki|WikiEmbed|InlineMath|DisplayMath)$/
const punctuation = /[!-/:-@[-`{-~]/

interface Mark {
  name: string
  from: number
  to: number
  escape: number[]
}

function marks(tree: Tree, doc: Text, from: number, to: number) {
  const found: Mark[] = []
  tree.iterate({
    from,
    to,
    enter(ref) {
      const { name, from: a, to: b } = ref
      const parent = ref.node.parent?.name
      let escape: number[]
      if (
        blockMarks.has(name) ||
        (name === 'CodeMark' && parent !== 'InlineCode') ||
        (name === 'TableDelimiter' && parent === 'Table')
      )
        // An ordered list keeps its number and loses its period.
        escape = [name === 'ListMark' && /\d/.test(doc.sliceString(a, a + 1)) ? b - 1 : a]
      else if (inlineMarks.has(name) || name === 'CodeMark' || name === 'TableDelimiter')
        escape = Array.from({ length: b - a }, (_, i) => a + i)
      else if (name === 'UnderlineMark' || name === 'InlineMath') escape = [a]
      else return
      found.push({
        name,
        from: a,
        to: b,
        escape: escape.filter((p) => punctuation.test(doc.sliceString(p, p + 1))),
      })
    },
  })
  return found
}

class TextInput implements Input {
  readonly lineChunks = false
  constructor(readonly doc: Text) {}
  get length() {
    return this.doc.length
  }
  chunk(from: number) {
    return this.doc.sliceString(from, Math.min(this.doc.length, from + 4096))
  }
  read(from: number, to: number) {
    return this.doc.sliceString(from, to)
  }
}

// Parse the changed document up to `upto`, reusing the current tree.
function parseAfter(state: EditorState, tree: Tree, changes: ChangeSet, upto: number) {
  const ranges: ChangedRange[] = []
  changes.iterChangedRanges((fromA, toA, fromB, toB) => ranges.push({ fromA, toA, fromB, toB }))
  const fragments = TreeFragment.applyChanges(
    TreeFragment.addTree(tree, [], tree.length < state.doc.length),
    ranges,
  )
  const doc = changes.apply(state.doc)
  const parse = markdownSupport.language.parser.startParse(new TextInput(doc), fragments, [
    { from: 0, to: doc.length },
  ])
  parse.stopAt(Math.min(upto, doc.length))
  for (let step = 0; step < 100_000; step++) {
    const done = parse.advance()
    if (done) return done
  }
  return null
}

function within(tree: Tree, pos: number, pattern: RegExp) {
  for (let node: SyntaxNode | null = tree.resolveInner(pos, 0); node; node = node.parent)
    if (pattern.test(node.name) && node.from < pos && pos < node.to) return true
  return false
}

// Whether text typed on this empty line would join the paragraph above it in
// a list item or quote, as a lazy continuation line, and move into that block.
export function lazyLine(state: EditorState, line: Line) {
  if (line.length || line.number === 1) return false
  const above = state.doc.line(line.number - 1)
  if (!/\S/.test(above.text)) return false
  let paragraph = false
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(above.to, -1); node; node = node.parent) {
    if (node.name === 'Paragraph') paragraph = true
    else if (paragraph && (node.name === 'ListItem' || node.name === 'Blockquote')) return true
  }
  return false
}

// Characters that can start or finish Markdown markup. Letters never do.
const markupish = /[^\p{L}]/u
const prefixOnly = /^[\s>#*+\-=_`~|\d.)[\]]*$/

export const literalTyping = EditorState.transactionFilter.of((tr): Transaction | TransactionSpec => {
  const state = tr.startState
  if (!tr.docChanged || !state.facet(formatting) || tr.annotation(Transaction.remote)) return tr
  const event = tr.annotation(Transaction.userEvent)
  const typing = event === 'input.type',
    deleting = event === 'delete' || !!event?.startsWith('delete.')
  if ((!typing && !deleting) || state.selection.ranges.length !== 1 || stylePending(state)) return tr
  let count = 0,
    from = 0,
    to = 0,
    insert = ''
  tr.changes.iterChanges((a, b, _c, _d, text) => {
    count++
    from = a
    to = b
    insert = text.toString()
  })
  if (count !== 1) return tr
  const { doc } = state
  const tree = ensureSyntaxTree(state, Math.min(doc.length, doc.lineAt(to).to + 1), 50)
  if (!tree) return tr
  let changed = false
  // Removing either character of an escape removes both, so a hidden
  // backslash never turns visible and an escaped "#" never becomes a heading.
  if (from < to)
    tree.iterate({
      from: Math.max(0, from - 1),
      to: Math.min(doc.length, to + 1),
      enter(node) {
        if (node.name !== 'Escape') return
        if (node.from < from && from < node.to && to >= node.to) from = node.from
        else if (from <= node.from && node.from < to && to < node.to) to = node.to
        else return
        changed = true
      },
    })
  // Text typed on the empty line under a list item or quote stays where the
  // caret is: a blank line keeps it out of that block.
  if (typing && from === to && !insert.startsWith(state.lineBreak) && lazyLine(state, doc.lineAt(from))) {
    insert = state.lineBreak + insert
    changed = true
  }
  if (typing && within(tree, from, raw)) return changed ? rebuild() : tr
  // Only look for new markup when the edit could have made some.
  const line = doc.lineAt(from)
  const before = doc.sliceString(line.from, from)
  const removed = doc.sliceString(from, to)
  const relevant = typing
    ? [...insert].some((ch) => markupish.test(ch) && (!/[\s\d]/.test(ch) || prefixOnly.test(before)))
    : /[^\p{L}\s]/u.test(removed) || /[#>*+\-=_`~|[$<.)\d]/.test(line.text)
  if (!relevant) return changed ? rebuild() : tr
  const changes = changed ? ChangeSet.of({ from, to, insert }, doc.length, state.lineBreak) : tr.changes
  const next = changes.apply(doc)
  const start = next.lineAt(changes.mapPos(from, -1)).from
  const endLine = next.lineAt(changes.mapPos(to, 1))
  const end = endLine.number < next.lines ? next.line(endLine.number + 1).to : endLine.to
  const after = parseAfter(state, tree, changes, end)
  if (!after) return changed ? rebuild() : tr
  // Markup that existed before the edit, in the edited document's positions.
  const known = marks(tree, doc, changes.invertedDesc.mapPos(start, -1), changes.invertedDesc.mapPos(end, 1))
    .map((m) => ({ ...m, from: changes.mapPos(m.from, 1), to: changes.mapPos(m.to, -1) }))
    .filter((m) => m.from < m.to)
  const escapes = new Set<number>()
  for (const mark of marks(after, next, start, end)) {
    if (known.some((k) => k.name === mark.name && k.from < mark.to && mark.from < k.to)) continue
    for (const pos of mark.escape) escapes.add(pos)
  }
  if (!escapes.size) return changed ? rebuild() : tr
  const escape = ChangeSet.of(
    [...escapes].sort((a, b) => a - b).map((pos) => ({ from: pos, insert: '\\' })),
    next.length,
  )
  const selection = (changed ? caret(changes) : (tr.selection ?? state.selection.map(changes))).map(escape, 1)
  return { ...spec(), changes: changes.compose(escape), selection }

  function caret(changes: ChangeSet) {
    return EditorSelection.single(changes.mapPos(typing ? to : from, 1))
  }
  function spec() {
    return {
      userEvent: event,
      scrollIntoView: tr.scrollIntoView,
      effects: tr.effects,
      annotations:
        tr.annotation(Transaction.addToHistory) === false ? Transaction.addToHistory.of(false) : [],
    }
  }
  function rebuild(): TransactionSpec {
    const changes = ChangeSet.of({ from, to, insert }, doc.length, state.lineBreak)
    return { ...spec(), changes, selection: caret(changes) }
  }
})
