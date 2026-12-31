import {
  pickedCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete'
import type { EditorView } from '@codemirror/view'
import { noteTags } from '../../markdown/noteTags'
import {
  canStartTag,
  groupTags,
  matchTags,
  noteCount,
  typedTag,
  validTag,
  withoutNotes,
} from '../../markdown/tags'
import type { Tag } from '../../api'
import { folded } from '../../lib/text'
import { wholeNote } from '../text/presentation'
import type { EditorProps } from '../types'
import { literal, type Suggestion } from './completions'

// Writes the whole tag, and a space so that the text can go on.
function apply(name: string) {
  return (view: EditorView, completion: Completion, from: number, to: number) => {
    const next = view.state.sliceDoc(to, to + 1)
    const space = !next || /[\r\n]/.test(next) ? ' ' : ''
    const insert = `#${name}${space}`
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length + (/[ \t]/.test(next) ? 1 : 0) },
      annotations: pickedCompletion.of(completion),
      userEvent: 'input.complete',
      scrollIntoView: true,
    })
  }
}

// Suggests the vault's tags after a "#".
export function tagSuggestions(props: () => Pick<EditorProps, 'doc' | 'tags'>) {
  let known: { from: number; tags: Promise<Tag[]> } | undefined
  return async function suggest(context: CompletionContext): Promise<CompletionResult | null> {
    const match = context.matchBefore(typedTag)
    if (!match) return null
    const { state, pos } = context,
      { from } = match
    const line = state.doc.lineAt(from)
    if (!canStartTag(line.text, from - line.from) || literal(state, from)) return null
    const name = match.text.slice(match.text.indexOf('#') + 1)
    // One request serves the whole word. The word itself isn't a tag yet.
    if (!name || known?.from !== from) {
      const { doc, tags } = props()
      const note = wholeNote(state)
      const own = noteTags(note === state ? state.sliceDoc(0, from) + state.sliceDoc(pos) : note.sliceDoc())
      known = {
        from,
        tags: tags().then(({ tags }) =>
          groupTags([
            ...withoutNotes(tags, new Set([doc.id])),
            ...own.map(({ name }) => ({ name, notes: [doc.id] })),
          ]),
        ),
      }
    }
    let tags: Tag[]
    try {
      tags = await known.tags
    } catch {
      return null
    }
    if (context.aborted) return null
    const options = matchTags(tags, name).map((tag): Suggestion => ({
      label: tag.name,
      detail: noteCount(tag),
      icon: 'hash',
      apply: apply(tag.name),
    }))
    const written = tags.some((tag) => folded(tag.name) === folded(name))
    // A finished word leaves Enter to start a new line.
    if (written && options.length === 1) return null
    if (!written && validTag(name))
      options.push({ label: name, displayLabel: `New tag ${name}`, icon: 'plus', apply: apply(name) })
    return options.length ? { from, to: pos, options, filter: false } : null
  }
}
