import { isolateHistory, undo } from '@codemirror/commands'
import { Annotation, MapMode, StateField, Transaction, type StateCommand } from '@codemirror/state'
import { languageNamed } from '../text/codeLanguages'
import { revealBlock } from '../text/reveal'
import { composed, escaped, settled } from './literal'
import { finished, type Backslashes, type Conversion } from './symbols'

// Turns finished symbols that are typed in Live Preview into formatting. The symbols come first,
// with their backslashes, and the formatting is a step of its own. So undo, or Backspace right
// after it, brings back plain symbols, and those stay as they are.

interface Typed extends Backslashes {
  /** What `own` was before the formatting that nothing followed yet. */
  before: readonly number[] | null
  /** Where a new block of code starts. Its first word can name the language. */
  code: number | null
}

const converted = Annotation.define<Conversion>()

const symbol = /\\[!-/:-@[-`{-~]/g

// A symbol that was deleted can be typed again, and then it counts like a new one. So nothing
// keeps the other half of its pair any more, nor what is left of the symbol before the caret.
function released(tr: Transaction) {
  const free: number[] = []
  tr.changes.iterChanges((from, to, at) => {
    const { from: start, text } = tr.newDoc.lineAt(at)
    const gone = tr.startState.sliceDoc(from, to)
    const left = /(?:\[ \]|[^\s\p{L}])*$/u.exec(text.slice(0, at - start))!.index
    for (const { 0: slash, index } of text.matchAll(symbol)) {
      const half = /[`*~=$]/.test(slash) && gone.includes(slash[1])
      if (half || (index >= left && start + index < at)) free.push(start + index)
    }
  })
  return free
}

const typed = StateField.define<Typed>({
  create: () => ({ own: [], loose: [], before: null, code: null }),
  update(value, tr) {
    const conversion = tr.annotation(converted)
    if (!tr.docChanged && !tr.selection && !conversion) return value
    let { own, loose, code } = value
    if (tr.docChanged) {
      const moved = (list: readonly number[]) =>
        list.map((pos) => tr.changes.mapPos(pos, 1, MapMode.TrackAfter)).filter((pos) => pos !== null)
      own = tr.isUserEvent('undo') && value.before ? value.before : moved(own)
      loose = moved(loose)
      const folio = tr.effects.flatMap((effect) => (effect.is(escaped) ? effect.value : []))
      if (tr.isUserEvent('input.type')) {
        const written: number[] = []
        tr.changes.iterChanges((_from, _to, at, _end, text) => {
          for (const { index } of text.toString().matchAll(/\\/g)) written.push(at + index)
        })
        own = [...own, ...written.filter((pos) => !folio.includes(pos))]
      }
      loose = [...loose, ...folio, ...(tr.isUserEvent('delete') ? released(tr) : [])]
      const done = tr.isUserEvent('input.language') || tr.newDoc.lines !== tr.startState.doc.lines
      code = code === null || done ? null : tr.changes.mapPos(code, -1)
      if (conversion?.code) code = tr.newSelection.main.head
    }
    return { own, loose, code, before: conversion ? value.own : null }
  },
})

/** What typing needs to know about the symbols in the text. */
export const typedSymbols = [composed, typed]

/** Adds the formatting that the last of the transactions has finished. */
export function withFormatting(transactions: readonly Transaction[]): readonly Transaction[] {
  const last = transactions.at(-1)
  if (!last) return transactions
  const wrote =
    (last.docChanged && last.annotation(Transaction.userEvent) === 'input.type') ||
    // An input method is done with its word.
    last.effects.some((effect) => effect.is(settled))
  const { state } = last
  const known = wrote && state.field(typed, false)
  const conversion = known && finished(state, known)
  if (!conversion) return transactions
  const { changes, anchor, same } = conversion
  if (same && last.docChanged) {
    // One step to undo, with the key that finished it.
    const typed = last.startState.update({
      changes: last.changes.compose(state.changes(changes)),
      selection: { anchor },
      userEvent: 'input.type',
      scrollIntoView: true,
      filter: false,
    })
    return [...transactions.slice(0, -1), typed]
  }
  const next = state.update({
    changes,
    selection: { anchor },
    annotations: [converted.of(conversion), isolateHistory.of('full')],
    userEvent: 'input.format',
    scrollIntoView: true,
  })
  return [...transactions, next]
}

/** Backspace right after symbols became formatting brings them back. */
export const keepSymbols: StateCommand = (target) =>
  !!target.state.field(typed, false)?.before && undo(target)

/** Enter after the first word of a new block of code takes it as the language, as in "```python". */
export const chooseLanguage: StateCommand = ({ state, dispatch }) => {
  const { main } = state.selection
  const code = state.field(typed, false)?.code
  if (code === null || code === undefined || !main.empty) return false
  const { to, number } = state.doc.lineAt(code)
  // The keyboard of a phone starts it with a capital.
  const word = state.sliceDoc(code, to).toLowerCase()
  // "ls" is a command far more often than LiveScript.
  if (main.head !== to || !word || word === 'ls' || !languageNamed(word)) return false
  const fence = state.doc.line(number - 1)
  const changes = state.changes([
    { from: fence.to, insert: word },
    { from: code, to },
  ])
  dispatch(
    state.update({
      changes,
      selection: { anchor: code + word.length },
      effects: revealBlock.of(code + word.length),
      annotations: isolateHistory.of('full'),
      userEvent: 'input.language',
      scrollIntoView: true,
    }),
  )
  return true
}
