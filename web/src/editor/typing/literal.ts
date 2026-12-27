import {
  ChangeSet,
  EditorSelection,
  EditorState,
  StateEffect,
  StateField,
  Transaction,
  type Text,
  type TransactionSpec,
} from '@codemirror/state'
import { TreeFragment, type ChangedRange, type Input, type Tree } from '@lezer/common'
import { stylePending } from './format'
import { formatting } from '../text/presentation'
import { markdownSupport } from '../../markdown/grammar'
import { enclosing, isRaw } from '../../markdown/nodes'
import { wholeTreeTo } from '../text/syntax'
import { changeWithGaps, ownMarkup, singleChange, type Edit } from '../text/transactions'

// Markdown that is typed in Live Preview is text at first. A "#", "- ", "1." or "**" stays a
// visible character: the editor stores it escaped, and the preview hides the backslash. That
// way nothing changes its look half-written. symbols.ts then says what is finished and becomes
// formatting. Source mode keeps plain Markdown.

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
const spanMarks = new Set([...inlineMarks, 'CodeMark', 'LinkMark'])
// HTML that would hide what is typed.
const hiddenText = new Set(['HTMLBlock', 'CommentBlock', 'ProcessingInstructionBlock', 'Comment'])
const punctuation = /[!-/:-@[-`{-~]/

interface Mark {
  name: string
  from: number
  to: number
  escape: number[]
}

// Whether a backslash is in front of it already. The backtick at the end of code can have one,
// because in code it is only a character. It would show if another one came in front of it.
const isEscaped = (doc: Text, pos: number) =>
  /\\*$/.exec(doc.sliceString(doc.lineAt(pos).from, pos))![0].length % 2 > 0

function marks(tree: Tree, doc: Text, from: number, to: number) {
  const found: Mark[] = []
  tree.iterate({
    from,
    to,
    enter(ref) {
      const { name, from: a, to: b } = ref
      const parent = ref.node.parent?.name
      // A "#" alone shows as it is and can become a tag. A space after it
      // would start a heading, and only then is it escaped.
      if (
        name === 'HeaderMark' &&
        parent?.startsWith('ATX') &&
        b === doc.lineAt(a).to &&
        /^[ \t>]*$/.test(doc.sliceString(doc.lineAt(a).from, a))
      )
        return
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
      else if (name === 'NoteComment') escape = [a, a + 1]
      else if (name === 'UnderlineMark' || name === 'InlineMath' || hiddenText.has(name)) escape = [a]
      // A link that is typed becomes one.
      else if (name === 'LinkMark') escape = []
      else return
      found.push({
        name,
        from: a,
        to: b,
        escape: escape.filter((p) => punctuation.test(doc.sliceString(p, p + 1)) && !isEscaped(doc, p)),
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

// Whether this is inside text that is taken as written, and not just beside it.
function inRaw(tree: Tree, pos: number) {
  let node = enclosing(tree.resolveInner(pos, 0), isRaw)
  while (node && (node.from === pos || node.to === pos)) node = enclosing(node.parent, isRaw)
  return !!node
}

// Characters that can start or finish Markdown markup. Letters never do.
const markupish = /[^\p{L}]/u
const emptyMarker = /^[ \t>]*(?:[-+*]|\d{1,9}[.)])[ \t]+$/
const prefixOnly = /^[\s>#*+\-=_`~|\d.)[\]]*$/

// Where backslashes have to go, in the text after the changes, so that an edit makes no markup.
function marksMade(
  state: EditorState,
  tree: Tree,
  changes: ChangeSet,
  { from, to, insert }: Edit,
  typing: boolean,
  own = { before: 0, after: 0 },
): number[] {
  const { doc } = state
  const { revealed } = state.facet(formatting)!
  const open = !!revealed && revealed.from < from && to < revealed.to
  if (typing && (open || inRaw(tree, from))) return []
  // Only look for new markup when the edit could have made some.
  const line = doc.lineAt(from)
  const before = doc.sliceString(line.from, from)
  const removed = doc.sliceString(from, to)
  // A letter or a space can only make a mark out of the "*" that it is next to, finish the name
  // of an HTML tag, or start a list below a paragraph, where a marker without text is none.
  const besideMark =
    /[*_~=]$|<[!/]?[a-z\d]*$/i.test(before) || /^[*_~=]/.test(line.text.slice(to - line.from))
  const relevant = typing
    ? besideMark ||
      emptyMarker.test(before) ||
      Array.from(insert).some((ch) => markupish.test(ch) && (!/[\s\d]/.test(ch) || prefixOnly.test(before)))
    : /[^\p{L}\s]/u.test(removed) || /[#>*+\-=_`~|[$<%.)\d]/.test(line.text)
  if (!relevant) return []
  const next = changes.apply(doc)
  const start = next.lineAt(changes.mapPos(from, -1)).from
  const endLine = next.lineAt(changes.mapPos(to, 1))
  const end = endLine.number < next.lines ? next.line(endLine.number + 1).to : endLine.to
  const after = parseAfter(state, tree, changes, end)
  if (!after) return []
  // Markup that existed before the edit, in the edited document's positions.
  const known = marks(tree, doc, changes.invertedDesc.mapPos(start, -1), changes.invertedDesc.mapPos(end, 1))
    .map((m) => ({ ...m, from: changes.mapPos(m.from, 1), to: changes.mapPos(m.to, -1) }))
    .filter((m) => m.from < m.to)
  const typedFrom = from + own.before,
    typedTo = from + insert.length - own.after
  const intended = ({ from: a, to: b }: Mark) =>
    (a >= from && b <= typedFrom) || (a >= typedTo && b <= from + insert.length)
  const escapes = new Set<number>()
  const found = marks(after, next, start, end)
  for (const mark of found) {
    if (intended(mark)) continue
    if (known.some((k) => k.name === mark.name && k.from < mark.to && mark.from < k.to)) continue
    for (const pos of mark.escape) escapes.add(pos)
  }
  // Nor may a typed character take the place of a mark that was there, such as another "*" at
  // the end of bold text, or a bracket in the text of a link.
  const stays = (k: Mark) => found.some((m) => m.name === k.name && m.from === k.from && m.to === k.to)
  if (typing && !escapes.size && !known.filter(({ name }) => spanMarks.has(name)).every(stays))
    for (let pos = typedFrom; pos < typedTo; pos++)
      if (/[*_~=`[\]]/.test(next.sliceString(pos, pos + 1))) escapes.add(pos)
  return [...escapes].sort((a, b) => a - b)
}

/** The backslashes that Folio wrote for an edit, by their places in the text after it. */
export const escaped = StateEffect.define<readonly number[]>()

// The changes that write them, and what tells symbols.ts about them.
const backslashes = (at: readonly number[], length: number) => ({
  changes: ChangeSet.of(
    at.map((from) => ({ from, insert: '\\' })),
    length,
  ),
  effects: escaped.of(at.map((pos, i) => pos + i)),
})

export const literalTyping = EditorState.transactionFilter.of((tr): Transaction | TransactionSpec => {
  const state = tr.startState
  if (!tr.docChanged || !state.facet(formatting) || tr.annotation(Transaction.remote)) return tr
  const event = tr.annotation(Transaction.userEvent)
  const typing = event === 'input.type',
    deleting = event === 'delete' || !!event?.startsWith('delete.')
  if ((!typing && !deleting) || state.selection.ranges.length !== 1 || stylePending(state)) return tr
  const edit = changeWithGaps(tr)
  if (!edit) return tr
  let { from, to } = edit.change
  const { insert } = edit.change
  const { doc } = state
  const tree = wholeTreeTo(state, Math.min(doc.length, doc.lineAt(to).to + 1))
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
  const changes = changed
    ? ChangeSet.of([{ from, to, insert }, ...edit.gaps], doc.length, state.lineBreak)
    : tr.changes
  const at = marksMade(state, tree, changes, { from, to, insert }, typing, tr.annotation(ownMarkup))
  if (!changed && !at.length) return tr
  const escape = backslashes(at, changes.newLength)
  const selection = changed
    ? EditorSelection.single(changes.mapPos(from, 1))
    : (tr.selection ?? state.selection.map(changes))
  return {
    changes: changes.compose(escape.changes),
    selection: selection.map(escape.changes, 1),
    userEvent: event,
    scrollIntoView: tr.scrollIntoView,
    effects: at.length ? [...tr.effects, escape.effects] : tr.effects,
    annotations: tr.annotation(Transaction.addToHistory) === false ? Transaction.addToHistory.of(false) : [],
  }
})

/** An input method starts to write, and it is done and its text has its backslashes. */
export const begun = StateEffect.define()
export const settled = StateEffect.define()

/**
 * What an input method writes: the note before it and all of its changes. No rule may touch
 * them while it still composes, or that would end it.
 */
export const composed = StateField.define<{ before: EditorState; changes: ChangeSet } | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(settled)) return null
      if (effect.is(begun))
        return tr.startState.facet(formatting) ? { before: tr.startState, changes: tr.changes } : null
    }
    if (!value || !tr.docChanged) return value
    const own = tr.isUserEvent('input.type') || tr.isUserEvent('delete')
    return own && !tr.annotation(Transaction.remote)
      ? { before: value.before, changes: value.changes.compose(tr.changes) }
      : null
  },
})

/** The backslashes for what an input method wrote, once it is done. */
export function settle(state: EditorState): TransactionSpec | null {
  const value = state.field(composed, false)
  if (!value) return null
  const { before, changes } = value
  const change = state.facet(formatting) && singleChange(value)
  const tree = change && wholeTreeTo(before, Math.min(before.doc.length, before.doc.lineAt(change.to).to + 1))
  const at = tree ? marksMade(before, tree, changes, change, true) : []
  const escape = backslashes(at, state.doc.length)
  return {
    changes: escape.changes,
    selection: state.selection.map(escape.changes, 1),
    effects: [settled.of(null), escape.effects],
    // Undo takes them back together with the word.
    userEvent: 'input.type.compose',
  }
}
