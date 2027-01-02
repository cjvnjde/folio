import { syntaxTree } from '@codemirror/language'
import { Compartment, Prec, StateEffect, type EditorState, type Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { isRaw } from '../../markdown/nodes'
import type { SpellChecker } from '../../spelling/spellChecker'
import { cellMarkers, markCells } from '../tables/tableSelection'
import type { Spelling } from '../types'

const off = { attributes: { spellcheck: 'false' } }
const uncheckedLine = Decoration.line(off)
const unchecked = Decoration.mark(off)

// What is no language in the text that shows: code, addresses, equations, HTML, tags,
// properties and names of footnotes.
const isUnchecked = (name: string) =>
  isRaw(name) ||
  /^(?:Tag|Footnote|LinkLabel|LinkTitle|Entity|UnderlineMark|TextColorMark|HighlightColorMark)$/.test(name)

// Tells the browser what to leave out: such text, or everything that Folio checks itself. A
// field in the text, such as the open cell of a table, is always for the browser.
function uncheckedParts({ state, visibleRanges }: EditorView, own: boolean) {
  const parts: Range<Decoration>[] = []
  const addLines = (from: number, to: number) => {
    for (let at = from; at <= to; at = state.doc.lineAt(at).to + 1)
      parts.push(uncheckedLine.range(state.doc.lineAt(at).from))
  }
  for (const range of visibleRanges) {
    if (own) addLines(range.from, range.to)
    else
      syntaxTree(state).iterate({
        ...range,
        enter({ type, from, to }) {
          if (!isUnchecked(type.name)) return
          const start = Math.max(from, range.from),
            end = Math.min(to, range.to)
          if (type.is('Block')) addLines(start, end)
          else if (start < end) parts.push(unchecked.range(start, end))
          return false
        },
      })
  }
  return Decoration.set(parts, true)
}

const hides = (own: boolean) =>
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = uncheckedParts(view, own)
      }
      update({ docChanged, viewportChanged, startState, state, view }: ViewUpdate) {
        if (docChanged || viewportChanged || syntaxTree(startState) !== syntaxTree(state))
          this.decorations = uncheckedParts(view, own)
      }
    },
    { decorations: (plugin) => plugin.decorations },
  )

/** A word of the note. */
interface Word {
  from: number
  to: number
  text: string
}

// A word with everything that is written together with it, which can also be an address, the
// name of a file or a piece of code. Such a thing can't start in the middle: "/usr" has no "usr".
const run =
  /(?<![\p{L}\p{M}\p{N}\\/@$]|(?<!\S)\.)[\p{L}\p{M}\p{N}]+(?:['’\-./\\@:_*~=+&]+[\p{L}\p{M}\p{N}]+)*/gu
// These are words: with a hyphen, an apostrophe, or a slash between two.
const language = /^[\p{L}\p{M}'’-]+(?:\/[\p{L}\p{M}'’-]+)?$/u

function* split({ from, text }: Word, by: string) {
  for (const part of text.split(by)) {
    yield { from, to: from + part.length, text: part }
    from += part.length + by.length
  }
}

/** The words between two places that are language. */
function* wordsIn(state: EditorState, from: number, to: number) {
  const gaps: { from: number; to: number }[] = []
  // What the parser has not reached can still turn out to be code.
  to = Math.min(to, syntaxTree(state).length)
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (!isUnchecked(node.name)) return
      gaps.push({ from, to: node.from })
      from = Math.max(from, node.to)
      return false
    },
  })
  gaps.push({ from, to })
  for (const gap of gaps) {
    if (gap.from >= gap.to) continue
    for (const { 0: text, index } of state.sliceDoc(gap.from, gap.to).matchAll(run)) {
      if (!language.test(text)) continue
      const start = gap.from + index
      yield* split({ from: start, to: start + text.length, text }, '/')
    }
  }
}

// Letters, short forms such as HTML and PDFs, and names such as CodeMirror are nobody's mistakes. The
// server takes no longer words into the dictionary (internal/server/words.go).
const isCheckable = (word: string) =>
  word.length > 1 &&
  word.length <= 60 &&
  !/^\P{Ll}+$|^\p{Lu}{2,}['’]?s$/u.test(word) &&
  !/\p{Ll}\p{Lu}/u.test(word)

// Of a word with hyphens, the parts that are wrong. Many are only right as a whole.
function wrongParts(word: Word, checker: SpellChecker): Word[] {
  if (!isCheckable(word.text) || checker.isRight(word.text) !== false) return []
  if (!word.text.includes('-')) return [word]
  return [...split(word, '-')].flatMap((part) => wrongParts(part, checker))
}

const wrongWords = (state: EditorState, from: number, to: number, checker: SpellChecker) =>
  [...wordsIn(state, from, to)].flatMap((word) => wrongParts(word, checker))

/** What Folio's check knows about the word at a place: that it is wrong, or the owner's own. */
export function checkedWord(state: EditorState, pos: number, checker: SpellChecker) {
  const line = state.doc.lineAt(pos)
  const word = [...wordsIn(state, line.from, line.to)].find(({ from, to }) => from <= pos && pos <= to)
  if (!word) return
  const own = isCheckable(word.text) ? checker.own.entry(word.text) : undefined
  if (own !== undefined) return { ...word, own }
  const wrong = wrongParts(word, checker).find(({ from, to }) => from <= pos && pos <= to)
  return wrong && { ...wrong, own }
}
export type CheckedWord = NonNullable<ReturnType<typeof checkedWord>>

const misspelled = Decoration.mark({ class: 'folio-misspelled' })
const checked = StateEffect.define()
// How long the cells of tables wait for the next change, in milliseconds.
const calm = 250

const marks = (checker: SpellChecker) =>
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      // Where someone is typing. The word there is not finished.
      private typing?: number
      private stale = false
      private cells = 0
      private readonly unwatch: () => void

      constructor(private readonly view: EditorView) {
        this.decorations = this.find()
        this.unwatch = checker.watch(() => view.dispatch({ effects: checked.of(null) }))
        this.markCells()
      }
      destroy() {
        this.unwatch()
        clearTimeout(this.cells)
        markCells(this.view, 'folio-misspelled')
      }

      update({
        docChanged,
        selectionSet,
        focusChanged,
        viewportChanged,
        transactions,
        ...states
      }: ViewUpdate) {
        const { startState, state, view } = states
        const before = this.typing
        if (
          transactions.some(
            (tr) => tr.docChanged && (tr.isUserEvent('input.type') || tr.isUserEvent('delete')),
          )
        )
          this.typing = state.selection.main.head
        else if (selectionSet || focusChanged) this.typing = undefined
        const news =
          docChanged ||
          syntaxTree(startState) !== syntaxTree(state) ||
          transactions.some((tr) => tr.effects.some((effect) => effect.is(checked)))
        this.stale ||= news || viewportChanged || this.typing !== before
        if (news) this.markCells()
        // Another mark around it would end the word that an input method composes.
        if (view.composing)
          for (const { changes } of transactions) this.decorations = this.decorations.map(changes)
        else if (this.stale) this.decorations = this.find()
      }

      private find() {
        this.stale = false
        const { state, visibleRanges } = this.view
        const { typing = -1 } = this
        const words = visibleRanges.flatMap(({ from, to }) => wrongWords(state, from, to, checker))
        const done = words.filter(({ from, to }) => typing < from || typing > to)
        return Decoration.set(done.map(({ from, to }) => misspelled.range(from, to)))
      }

      // The cells of a table are not part of the text that shows.
      markCells() {
        clearTimeout(this.cells)
        this.cells = window.setTimeout(() => {
          const { view } = this
          markCells(view, 'folio-misspelled', (from, to) => wrongWords(view.state, from, to, checker))
        }, calm)
      }
    },
    {
      decorations: (plugin) => plugin.decorations,
      provide: (plugin) => cellMarkers.of((view) => view.plugin(plugin)?.markCells()),
      eventObservers: {
        // The menu then has the suggestions when it opens.
        pointerover({ target }) {
          const word = (target as Element).closest('.folio-misspelled')
          if (word) void checker.suggest(word.textContent)
        },
      },
    },
  )

function check(spelling: Spelling) {
  if (spelling === 'off') return EditorView.contentAttributes.of({ spellcheck: 'false' })
  const own = spelling !== 'browser'
  return [
    EditorView.contentAttributes.of({ spellcheck: 'true' }),
    // Inside the marks of the preview, which stay in their places.
    Prec.high([hides(own), own ? marks(spelling) : []]),
  ]
}

const compartment = new Compartment()
/** Checks the spelling of what is written, but not of code and the like. */
export const spellCheck = (spelling: Spelling) => compartment.of(check(spelling))
export const otherSpellCheck = (spelling: Spelling) => compartment.reconfigure(check(spelling))
