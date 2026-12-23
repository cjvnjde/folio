import {
  autocompletion,
  type CompletionContext,
  type Completion,
  type CompletionSource,
} from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { Entry } from '../api'
import { headings } from '../markdown/headings'
import { enclosing, isInert, isRaw } from '../markdown/nodes'
import { imagePath, videoPath } from '../vault/fileTypes'
import { resolve, wikiTarget } from '../vault/links'
import { iconFolder, noteLink } from '../vault/paths'
import { icon, type IconName } from './icons'
import type { EditorProps } from './types'

export type Suggestion = Completion & { icon?: IconName; className?: string }

// Shows the name of a file with its folder beside it. The start of the name
// matches best, until a slash asks for a path.
function suggestFile(entry: Entry, query: string, prefix = ''): Suggestion {
  const path = entry.kind === 'note' ? entry.path.replace(/\.md$/i, '') : entry.path
  const at = path.lastIndexOf('/')
  const name = path.slice(at + 1),
    folder = at > 0 ? path.slice(0, at) : undefined
  return {
    label: prefix + (folder && !query.includes('/') ? `${name} ${folder}` : path),
    displayLabel: name,
    detail: folder,
    icon:
      entry.kind === 'note'
        ? 'note'
        : imagePath.test(entry.path)
          ? 'image'
          : videoPath.test(entry.path)
            ? 'film'
            : 'file',
  }
}

function sameSearch(query: string, valid: RegExp) {
  return (text: string) => valid.test(text) && text.includes('/') === query.includes('/')
}

// Whether the text here is code, a link or another part that is taken as written.
export function literal(state: EditorState, pos: number) {
  const node = syntaxTree(state).resolveInner(pos, 1)
  return !!enclosing(node, (name) => isRaw(name) || name === 'Link' || name === 'Image')
}

export function noteMentions(context: CompletionContext, path: string, entries: Entry[]) {
  const match = context.matchBefore(/@[^@\[\]\n`]*$/)
  if (!match) return null
  const { state } = context
  if (match.from && !/[\s([{“‘"']/.test(state.sliceDoc(match.from - 1, match.from))) return null
  if (literal(state, match.from)) return null
  const options: Suggestion[] = []
  for (const entry of entries) {
    if (entry.deleted || entry.kind !== 'note' || entry.path === path) continue
    options.push({ ...suggestFile(entry, match.text, '@'), apply: noteLink(path, entry.path) })
  }
  return { from: match.from, options, validFor: sameSearch(match.text, /^@[^@\[\]\n`]*$/) }
}

export function fileSuggestions(props: () => EditorProps) {
  return async function suggest(context: CompletionContext) {
    const match = context.matchBefore(/\[\[[^\[\]\n|]*/)
    if (!match) return noteMentions(context, props().doc.path, props().entries)
    if (enclosing(syntaxTree(context.state).resolveInner(match.from, 1), isInert)) return null
    const { entries, doc, read } = props()
    const after = context.state.doc.sliceString(context.pos, context.pos + 2)
    const query = match.text.slice(2),
      hash = query.indexOf('#')
    const close = after.startsWith('|') || after === ']]' ? '' : after.startsWith(']') ? ']' : ']]'
    let from = match.from + 2
    const options: Suggestion[] = []
    if (hash === -1) {
      // Links mostly go to notes, and embeds to files.
      const first = context.state.sliceDoc(Math.max(0, match.from - 1), match.from) === '!' ? 'asset' : 'note'
      for (const entry of entries) {
        // As with "@", not the note itself. Page icons are the app's own files.
        if (entry.deleted || entry.kind === 'folder' || entry.id === doc.id) continue
        if (entry.path.startsWith(`${iconFolder}/`)) continue
        options.push({
          ...suggestFile(entry, query),
          boost: entry.kind === first ? 1 : 0,
          apply: wikiTarget(entry, doc.path, entries) + close,
        })
      }
      return { from, options, validFor: sameSearch(query, /^[^\[\]\n#|]*$/) }
    } else {
      const name = query.slice(0, hash)
      const matches = name ? resolve(name, true, doc.path, entries) : [doc]
      if (matches.length !== 1 || matches[0].kind !== 'note') return null
      let text: string
      try {
        text = matches[0].id === doc.id ? context.state.doc.toString() : (await read(matches[0].id)).text
      } catch {
        return null
      }
      if (context.aborted) return null
      from += hash + 1
      for (const heading of headings(text)) {
        options.push({
          label: heading.title,
          detail: `H${heading.level}`,
          apply: heading.slug + close,
          icon: 'heading',
        })
      }
      for (const block of text.matchAll(/(?:^|\s)(\^[\w-]+)[ \t]*$/gm))
        options.push({ label: block[1], apply: block[1] + close, icon: 'link' })
    }
    return { from, options, validFor: /^[^\[\]\n#|]*$/ }
  }
}

export function wikiPicker(props: () => EditorProps, extra: CompletionSource[] = []) {
  return autocompletion({
    override: [fileSuggestions(props), ...extra],
    activateOnTypingDelay: 65,
    maxRenderedOptions: 30,
    icons: false,
    optionClass: ({ className }: Suggestion) => className ?? '',
    addToOptions: [{ render: ({ icon: name }: Suggestion) => (name ? icon(name) : null), position: 20 }],
  })
}
