import { Compartment, type StateEffect } from '@codemirror/state'
import { EditorView, lineNumbers, placeholder } from '@codemirror/view'
import type { Entry } from '../api'
import { automationNotes, skillNotes } from '../vault/noteFolders'
import { isProject } from '../vault/projects'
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
/** What an empty note says. A project note is free text, so this is all that explains it. */
function emptyHint({ source, doc }: EditorProps) {
  if (isProject(doc)) return 'Write what the assistant should always know here'
  if (skillNotes.has(doc.path)) return 'Write what the assistant should do when this skill applies'
  if (automationNotes.has(doc.path)) return 'Write what the assistant should do on each run'
  // "/" is an ordinary character in Source.
  return source ? 'Start writing…' : 'Write, or type / for commands'
}
const modeExtension = (props: EditorProps) => [
  props.source ? lineNumbers() : [],
  placeholder(emptyHint(props)),
]

export const displayMode = (props: EditorProps) => [
  theme.of(themeExtension(props.dark)),
  mode.of(modeExtension(props)),
  whitespace.of(invisibles(props.invisibles)),
  spellCheck(props.spelling),
]

export function displayChanges(view: EditorView, before: EditorProps, now: EditorProps) {
  const effects: StateEffect<unknown>[] = []
  if (now.source !== before.source || emptyHint(now) !== emptyHint(before))
    effects.push(view.scrollSnapshot(), mode.reconfigure(modeExtension(now)))
  if (now.dark !== before.dark) effects.push(theme.reconfigure(themeExtension(now.dark)))
  if (now.invisibles !== before.invisibles) effects.push(whitespace.reconfigure(invisibles(now.invisibles)))
  if (now.spelling !== before.spelling) effects.push(otherSpellCheck(now.spelling))
  if (
    now.source !== before.source ||
    now.revealMarkup !== before.revealMarkup ||
    now.dark !== before.dark ||
    now.entries !== before.entries ||
    now.servers !== before.servers ||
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
