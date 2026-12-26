import { Compartment, type StateEffect } from '@codemirror/state'
import { EditorView, lineNumbers, placeholder } from '@codemirror/view'
import type { Entry } from '../api'
import { invisibles } from './preview/invisibles'
import { redraw } from './text/reveal'
import { otherSpellCheck, spellCheck } from './marks/spelling'
import type { EditorProps } from './types'
import { showsNotes } from './preview/widgets'

// What the user can switch while a note is open.
const mode = new Compartment(),
  theme = new Compartment(),
  whitespace = new Compartment()

const darkTheme = EditorView.theme({}, { dark: true })
const themeExtension = (dark: boolean) => (dark ? darkTheme : [])
// "/" is an ordinary character in Source.
const modeExtension = (source: boolean) =>
  source ? [lineNumbers(), placeholder('Start writing…')] : placeholder('Write, or type / for commands')

export const displayMode = ({ dark, source, invisibles: shown, spelling }: EditorProps) => [
  theme.of(themeExtension(dark)),
  mode.of(modeExtension(source)),
  whitespace.of(invisibles(shown)),
  spellCheck(spelling),
]

export function displayChanges(view: EditorView, before: EditorProps, now: EditorProps) {
  const effects: StateEffect<unknown>[] = []
  if (now.source !== before.source)
    effects.push(view.scrollSnapshot(), mode.reconfigure(modeExtension(now.source)))
  if (now.dark !== before.dark) effects.push(theme.reconfigure(themeExtension(now.dark)))
  if (now.invisibles !== before.invisibles) effects.push(whitespace.reconfigure(invisibles(now.invisibles)))
  if (now.spelling !== before.spelling) effects.push(otherSpellCheck(now.spelling))
  if (
    now.source !== before.source ||
    now.revealMarkup !== before.revealMarkup ||
    now.dark !== before.dark ||
    now.entries !== before.entries ||
    now.doc.path !== before.doc.path
  )
    effects.push(redraw.of(null))
  return effects
}

const sameFile = (a: Entry, b: Entry) =>
  a.id === b.id && a.path === b.path && a.kind === b.kind && !a.deleted === !b.deleted

/**
 * The files as the editor knows them from now on. Each save of the open note changes its own
 * entry. Nothing on the page looks different then, unless a block shows a passage of notes,
 * so the list stays the same and with it all that was drawn from it.
 */
export function knownFiles(view: EditorView, before: EditorProps, { entries, doc }: EditorProps) {
  const known = before.entries
  if (entries === known) return known
  const unchanged =
    entries.length === known.length &&
    entries.every((entry, i) => entry === known[i] || (entry.id === doc.id && sameFile(entry, known[i])))
  return unchanged && !showsNotes(view) ? known : entries
}
