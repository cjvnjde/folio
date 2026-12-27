import { completionStatus } from '@codemirror/autocomplete'
import { StateEffect, type EditorState } from '@codemirror/state'
import {
  Decoration,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type EditorView,
  type KeyBinding,
  type ViewUpdate,
} from '@codemirror/view'
import { enclosing, isRaw } from '../../markdown/nodes'
import { treeTo } from '../text/syntax'
import { singleChange } from '../text/transactions'
import type { EditorProps } from '../types'

// Pale words after the caret that show how the text could go on. They come when someone stops
// writing for a moment, and are no part of the note before they are taken.

// How long to wait for the next key, in milliseconds.
const pause = 500
// How long to ask nothing after an error. Each pause would bring the same one.
const rest = 60_000
// How much of the text a suggestion needs, before the caret and after it.
const reach = { before: 2000, after: 500 }

const suggested = StateEffect.define<string>()

class Words extends WidgetType {
  constructor(readonly text: string) {
    super()
  }
  override eq(other: Words) {
    return other.text === this.text
  }
  toDOM(view: EditorView) {
    const words = document.createElement('span')
    words.className = 'folio-next-words'
    words.ariaHidden = 'true'
    words.textContent = this.text
    // The keyboard of a phone has no Tab. The text keeps the focus.
    words.onmousedown = (event) => event.preventDefault()
    words.onclick = () => view.plugin(suggestions)?.take()
    return words
  }
  // Not drawn anew with each letter that is typed over it, which would let it appear again.
  override updateDOM(words: HTMLElement) {
    words.textContent = this.text
    return true
  }
}

/** Whether the caret is where words can follow: at the end of a line that has some, but not in code or a table. */
function goesOn(state: EditorState) {
  const { ranges, main } = state.selection
  if (ranges.length > 1 || !main.empty || state.readOnly || completionStatus(state)) return false
  const { from, to } = state.doc.lineAt(main.head)
  if (state.sliceDoc(main.head, to).trim() || !/[\p{L}\p{N}]/u.test(state.sliceDoc(from, main.head)))
    return false
  const node = treeTo(state, to).resolveInner(main.head, -1)
  return !enclosing(node, (name) => isRaw(name) || name === 'Table')
}

/** The text around the caret, without the properties of the note and without half a word or emoji. */
function around(state: EditorState) {
  const { head } = state.selection.main
  const start = treeTo(state, head).topNode.getChild('Frontmatter')?.to ?? 0
  const from = Math.max(start, head - reach.before)
  const to = Math.min(state.doc.length, head + reach.after)
  const before = state.sliceDoc(from, head)
  const after = state.sliceDoc(head, to)
  return {
    before: from > start ? before.replace(/^(?:\S+(?=\s)|[\uDC00-\uDFFF])/, '') : before,
    after: to < state.doc.length ? after.replace(/(?:(?<=\s)\S+|[\uD800-\uDBFF])$/, '') : after,
  }
}

class Suggestions {
  decorations: DecorationSet = Decoration.none
  private words = ''
  private timer = 0
  private asking?: AbortController
  private failed = -Infinity

  constructor(
    private readonly view: EditorView,
    private readonly props: () => EditorProps,
  ) {}
  destroy() {
    this.stop()
  }

  update({ docChanged, selectionSet, focusChanged, transactions, state, view }: ViewUpdate) {
    for (const effect of transactions.flatMap((tr) => tr.effects))
      if (effect.is(suggested)) return this.show(effect.value, state)
    if (!docChanged && !selectionSet && !(focusChanged && !view.hasFocus)) return
    this.stop()
    const left = transactions.length === 1 && docChanged ? this.left(transactions[0]) : ''
    this.show(left, state)
    const wrote = transactions.some((tr) => tr.isUserEvent('input.type') || tr.isUserEvent('input.complete'))
    if (wrote && docChanged && !left) this.timer = window.setTimeout(this.find, pause)
  }
  private stop() {
    clearTimeout(this.timer)
    this.asking?.abort()
  }
  private show(words: string, { selection }: EditorState) {
    this.words = words
    this.decorations = words
      ? Decoration.set(Decoration.widget({ widget: new Words(words), side: 1 }).range(selection.main.head))
      : Decoration.none
  }
  // What someone types can be what stands there already. Then the other words stay.
  private left(tr: ViewUpdate['transactions'][number]) {
    const change = singleChange(tr)
    const { main } = tr.startState.selection
    if (!change?.insert || change.from !== main.head || change.to !== main.head) return ''
    const { head, empty } = tr.newSelection.main
    if (!empty || head !== change.from + change.insert.length) return ''
    return this.words.startsWith(change.insert) ? this.words.slice(change.insert.length) : ''
  }

  private readonly ready = () => this.view.hasFocus && !this.view.composing && goesOn(this.view.state)
  private find = async () => {
    const { nextWords } = this.props()
    if (!nextWords || Date.now() - this.failed < rest || !this.ready()) return
    const asking = (this.asking = new AbortController())
    const { before, after } = around(this.view.state)
    try {
      const words = await nextWords(before, after, asking.signal)
      if (words && !asking.signal.aborted && this.ready())
        this.view.dispatch({ effects: suggested.of(words) })
    } catch {
      if (!asking.signal.aborted) this.failed = Date.now()
    }
  }

  /** Writes the words that stand there, or only the first one. */
  take(one = false) {
    const insert = one ? /^\s*\S+/.exec(this.words)?.[0] : this.words
    if (!insert) return false
    const { head } = this.view.state.selection.main
    this.view.dispatch({
      changes: { from: head, insert },
      selection: { anchor: head + insert.length },
      scrollIntoView: true,
      userEvent: 'input.complete',
    })
    return true
  }
  hide() {
    if (!this.words) return false
    this.view.dispatch({ effects: suggested.of('') })
    return true
  }
}

const suggestions = ViewPlugin.fromClass(Suggestions, { decorations: (plugin) => plugin.decorations })

export const nextWords = (props: () => EditorProps) => suggestions.of(props)

/** The keys for the words that stand after the caret. Without some, they do what they always do. */
export const nextWordsKeys: KeyBinding[] = [
  { key: 'Tab', run: (view) => !!view.plugin(suggestions)?.take() },
  { key: 'Ctrl-ArrowRight', mac: 'Alt-ArrowRight', run: (view) => !!view.plugin(suggestions)?.take(true) },
  { key: 'Escape', run: (view) => !!view.plugin(suggestions)?.hide() },
]
