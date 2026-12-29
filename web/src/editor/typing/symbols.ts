import type { EditorState, Line, TransactionSpec } from '@codemirror/state'
import type { Tree } from '@lezer/common'
import { enclosing, isOwnBlock, isRaw } from '../../markdown/nodes'
import { roomFor } from '../text/newBlock'
import { formatting, inCell, inMessage } from '../text/presentation'
import { treeTo } from '../text/syntax'

// Which typed symbols are finished, and what they become: a pair with its last mark, such as
// `code`, a mark for the whole line with the space after it, such as "# ", and an arrow or a
// sign between two spaces. A mark that is only half there stays text, and so does everything
// between two backticks.

/** The backslashes in the text that count here, by their places. */
export interface Backslashes {
  /** Those of the owner. In code and in equations they belong to what is written. */
  own: readonly number[]
  /** Those that Folio wrote for a symbol that was typed. Any other keeps its symbol as it is. */
  loose: readonly number[]
}

export interface Conversion {
  changes: TransactionSpec['changes']
  /** Where the caret goes. */
  anchor: number
  /** Whether the caret goes into a new block of code. */
  code?: boolean
  /** Whether it looks as it was typed, so that there is nothing for Backspace to bring back. */
  same?: boolean
}

// A character as the reader sees it, and what the note has for it.
interface Seen {
  ch: string
  from: number
  to: number
  // Whether a backslash keeps it as it is.
  held: boolean
}

// Stands for a mark that is formatting already, and for code, an equation or an address.
const drawn = '\uFFFC'

function seen(state: EditorState, tree: Tree, line: Line, { loose }: Backslashes) {
  const chars: Seen[] = []
  let pos = line.from
  const plain = (end: number) => {
    for (; pos < end; pos++)
      chars.push({ ch: line.text[pos - line.from], from: pos, to: pos + 1, held: false })
  }
  tree.iterate({
    from: line.from,
    to: line.to,
    enter({ name, from, to }) {
      if (from < pos || to > line.to || from === to) return
      const escape = name === 'Escape'
      if (!escape && !isRaw(name) && !name.endsWith('Mark')) return
      plain(from)
      const ch = escape ? state.sliceDoc(from + 1, to) : drawn
      chars.push({ ch, from, to, held: escape && !loose.includes(from) })
      pos = to
      return false
    },
  })
  plain(line.to)
  return chars
}

// By the mark, longest first: the node that it has to make.
const pairs = {
  '**': 'StrongEmphasis',
  '~~': 'Strikethrough',
  '==': 'Highlight',
  '`': 'InlineCode',
  '*': 'Emphasis',
  $: 'InlineMath',
}
type Mark = keyof typeof pairs
const marks = Object.keys(pairs) as Mark[]

const signs: Record<string, string> = {
  '->': '→',
  '<-': '←',
  '=>': '⇒',
  '<=': '≤',
  '>=': '≥',
  '!=': '≠',
  '~=': '≈',
  '+-': '±',
}

// What can stand in front of the first mark of a pair, so that 5*3*2 stays as it is.
const opens = /^$|[\s([{"'“‘„«—–/>\uFFFC-]/
// The same behind the last one, when the first one is typed after it.
const closes = /^$|[\s.,;:!?)\]}"'”’»—–/\uFFFC-]/
// The first of two amounts of money, as in $5-$10 or $5, or US$10.
const amount = /^\d.*(?:[^\p{L}\d)\]}|!']| \p{Lu}{1,3})$/u

// Whether these characters end in code whose last backtick is still missing. Nothing changes there.
const inCode = (chars: Seen[]) =>
  chars.filter(({ ch, held }, i) => ch === '`' && !held && opens.test(chars[i - 1]?.ch ?? '')).length % 2 > 0

// Where the text of the pair that the caret has just finished starts and ends.
function pairAt(text: string, at: number, mark: Mark) {
  const { length } = mark
  const [ch] = mark
  if (text.slice(at - length, at) !== mark) return null
  const last = at - length
  const first = text.lastIndexOf(mark, last - length - 1)
  // The other mark is in front of it, or else behind.
  const spans = [
    { from: first + length, to: last, there: first >= 0 && last > first + length },
    {
      from: at,
      to: text.indexOf(mark, at),
      there: closes.test(text.charAt(text.indexOf(mark, at) + length)),
    },
  ]
  return spans.find(({ from, to, there }) => {
    const words = text.slice(from, to)
    if (!there || to <= from || words !== words.trim() || words.startsWith(ch) || words.endsWith(ch)) return
    const before = text.charAt(from - length - 1)
    return opens.test(before) && text.charAt(to + length) !== ch && !(mark === '$' && amount.test(words))
  })
}

function convertPair(state: EditorState, tree: Tree, line: Line, slashes: Backslashes): Conversion | null {
  const { head } = state.selection.main
  const chars = seen(state, tree, line, slashes)
  const text = chars.map(({ ch }) => ch).join('')
  const at = chars.findIndex(({ from }) => from >= head)
  const caret = at < 0 ? chars.length : at
  const code = inCode(chars.slice(0, caret - 1))
  for (const mark of marks) {
    const { length } = mark
    const words = pairAt(text, caret, mark)
    if (!words || (code && mark !== '`')) continue
    const open = chars.slice(words.from - length, words.from),
      close = chars.slice(words.to, words.to + length)
    if ([...open, ...close].some(({ held }) => held)) continue
    const from = open[0].from
    const raw = mark === '`' || mark === '$'
    // A backslash is a character like any other in there. Those that only kept a symbol go.
    const inner = raw
      ? chars.slice(words.from, words.to).filter((char) => !slashes.own.includes(char.from))
      : []
    // Only they change, so that a comment on the text between the marks stays in its place.
    const changes = state.changes(
      [...open, ...inner, ...close]
        .filter(({ ch, from, to }) => ch !== drawn && to - from > ch.length)
        .map(({ from }) => ({ from, to: from + 1 })),
    )
    const next = state.update({ changes }).state
    const to = changes.mapPos(close.at(-1)!.to)
    // Whether it is one now: it can cross other formatting, for example.
    const node = enclosing(treeTo(next, to).resolveInner(from, 1), (name) => name === pairs[mark])
    if (node?.from !== from || node.to !== to) continue
    const inFront = words.from === caret && mark !== '$'
    return {
      changes,
      anchor: inFront ? from + length : to,
      same: mark === '$' && state.facet(inMessage) && !state.facet(inCell),
    }
  }
  return null
}

function convertSign(state: EditorState, tree: Tree, line: Line, slashes: Backslashes): Conversion | null {
  const { head } = state.selection.main
  const chars = seen(state, tree, line, slashes).filter(({ to }) => to <= head)
  const before = chars.at(-4),
    first = chars.at(-3),
    last = chars.at(-2)
  if (!first || !last || (before && !/\s/.test(before.ch))) return null
  const insert = signs[first.ch + last.ch]
  if (!insert || first.held || last.held || inCode(chars)) return null
  const { from } = first
  return { changes: { from, to: last.to, insert }, anchor: from + insert.length + head - last.to }
}

// What a line can start with, and how it is written.
const lines: [RegExp, (typed: string) => string][] = [
  [/^#{1,6} $/, (typed) => typed],
  [/^[-*+] $/, () => '- '],
  [/^1[.)] $/, () => '1. '],
  [/^\[ ?\] $/, () => '- [ ] '],
  [/^> $/, (typed) => typed],
]
const item = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/

function convertLine(state: EditorState, tree: Tree, line: Line, { loose }: Backslashes): Conversion | null {
  // A cell has no blocks.
  if (state.facet(inCell)) return null
  const { head } = state.selection.main
  const raw = line.text.slice(0, head - line.from)
  const around = /^(?:[ \t]*>[ \t]?)*[ \t]*/.exec(raw)![0]
  const quoted = around.includes('>')
  // An item can become a task. Below a paragraph, "* " alone is none yet.
  const isItem = tree.resolveInner(line.from + around.length, 1).name === 'ListMark'
  const [mark = ''] = (isItem && item.exec(raw.slice(around.length))) || []
  const from = line.from + around.length + mark.length
  const typed = raw.slice(from - line.from).replaceAll('\\', '')
  const slash = raw.indexOf('\\', from - line.from)
  if (slash < 0 ? !item.test(typed) : !loose.includes(line.from + slash)) return null
  const rest = line.text.slice(raw.length)
  for (const [pattern, write] of lines) {
    if (!pattern.test(typed) || (mark && typed[0] !== '[') || (quoted && typed === '> ')) continue
    const insert = mark ? write(typed).replace(item, '') : write(typed)
    // The rules keep it apart from the text above.
    const removal = state.update({ changes: { from, to: head }, filter: false })
    const next = removal.state.update({ changes: { from, insert }, userEvent: 'input.format' })
    return { changes: removal.changes.compose(next.changes), anchor: next.changes.mapPos(from, 1) }
  }
  if (mark || rest.trim() || (typed !== '```' && typed !== '---')) return null
  if (around) {
    if (typed === '---') return null
    const insert = `\`\`\`\n${around}\n${around}\`\`\``
    return { changes: { from, to: line.to, insert }, anchor: from + 4 + around.length, code: true }
  }
  const removal = state.changes({ from, to: line.to })
  const { prefix, suffix } = roomFor({ doc: removal.apply(state.doc) }, from)
  // At the start of a note, "---" would begin the properties.
  const block = typed === '```' ? '```\n\n```' : from ? '---' : '***'
  const insert = prefix + block + suffix
  const code = typed === '```'
  return {
    changes: { from, to: line.to, insert },
    anchor: from + (code ? prefix.length + 4 : insert.length),
    code,
  }
}

// The end of a block of code from someone who types both of its fences. The second one is there
// already, so the caret goes on below it.
function closeCode({ doc }: EditorState, line: Line): Conversion | null {
  if (!/^[ \t>]*```$/.test(line.text) || line.number === doc.lines) return null
  const fence = doc.line(line.number + 1)
  if (fence.text !== line.text) return null
  const removal = { from: line.from, to: fence.from }
  const moved = fence.to - (removal.to - removal.from)
  if (fence.number === doc.lines)
    return { changes: [removal, { from: fence.to, insert: '\n\n' }], anchor: moved + 2, same: true }
  // The line to write on, below an empty one.
  const [below] = /^\n(?:[ \t]*\n(?=[ \t]*(?:\n|$)))?/.exec(doc.sliceString(fence.to, fence.to + 200, '\n'))!
  return { changes: removal, anchor: moved + below.length, same: true }
}

/** What becomes of the symbols that the caret has just finished, if anything. */
export function finished(state: EditorState, slashes: Backslashes): Conversion | null {
  const { ranges, main } = state.selection
  if (!state.facet(formatting) || ranges.length > 1 || !main.empty) return null
  const { head } = main
  const line = state.doc.lineAt(head)
  const last = state.sliceDoc(Math.max(line.from, head - 1), head)
  if (!/[`*~=$\-\s]/.test(last)) return null
  const tree = treeTo(state, line.to)
  // A table has cells of its own, but in a message it is only text.
  const own = (name: string) => isOwnBlock(name) && !(name === 'Table' && state.facet(inMessage))
  const inside = enclosing(tree.resolveInner(head, -1), (name) => isRaw(name) || own(name))
  if (inside?.name === 'FencedCode' && inside.to === head && head === line.to) return closeCode(state, line)
  if (inside && inside.from < head && head <= inside.to) return null
  return (
    convertLine(state, tree, line, slashes) ??
    (last === ' ' ? convertSign(state, tree, line, slashes) : convertPair(state, tree, line, slashes))
  )
}
