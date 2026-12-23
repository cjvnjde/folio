import { Compartment, type StateEffect } from '@codemirror/state'
import { EditorView, lineNumbers, placeholder } from '@codemirror/view'
import { invisibles } from './invisibles'
import { redraw } from './reveal'
import type { EditorProps } from './types'

// What the user can switch while a note is open.
const mode = new Compartment(),
  theme = new Compartment(),
  whitespace = new Compartment()

const darkTheme = EditorView.theme({}, { dark: true })
const themeExtension = (dark: boolean) => (dark ? darkTheme : [])
// "/" is an ordinary character in Source.
const modeExtension = (source: boolean) =>
  source ? [lineNumbers(), placeholder('Start writing…')] : placeholder('Write, or type / for commands')

export const displayMode = ({ dark, source, invisibles: shown }: EditorProps) => [
  theme.of(themeExtension(dark)),
  mode.of(modeExtension(source)),
  whitespace.of(invisibles(shown)),
]

export function displayChanges(view: EditorView, before: EditorProps, now: EditorProps) {
  const effects: StateEffect<unknown>[] = []
  if (now.source !== before.source)
    effects.push(view.scrollSnapshot(), mode.reconfigure(modeExtension(now.source)))
  if (now.dark !== before.dark) effects.push(theme.reconfigure(themeExtension(now.dark)))
  if (now.invisibles !== before.invisibles) effects.push(whitespace.reconfigure(invisibles(now.invisibles)))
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
