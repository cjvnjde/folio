import {
  autocompletion,
  type CompletionContext,
  type Completion,
  type CompletionSource,
} from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { Entry } from '../../api'
import { hiddenNow } from '../../sync/hidden'
import { headings } from '../../markdown/headings'
import { enclosing, isInert, isRaw } from '../../markdown/nodes'
import { imagePath, videoPath } from '../../vault/fileTypes'
import { resolve, wikiTarget } from '../../vault/links'
import { dirname, iconFolder, join, noteLink } from '../../vault/paths'
import { oneForm } from '../../lib/text'
import { label } from '../../vault/titles'
import { icon, type IconName } from '../parts/icons'
import { wholeNote } from '../text/presentation'
import type { EditorProps } from '../types'

export type Suggestion = Completion & { icon?: IconName; emoji?: string; className?: string }

/** How a list of files shows one: its name, with the folder beside it. */
export function describeFile(entry: Entry) {
  const icon: IconName =
    entry.kind === 'note'
      ? 'note'
      : imagePath.test(entry.path)
        ? 'image'
        : videoPath.test(entry.path)
          ? 'film'
          : 'file'
  return { name: label(entry), folder: dirname(entry.path), icon }
}

/** What a note can link to. Page icons are the app's own files. */
export const linkable = (entries: Entry[], doc: Pick<Entry, 'id'>) =>
  entries.filter(
    ({ id, kind, path, deleted }) =>
      !deleted && kind !== 'folder' && id !== doc.id && !path.startsWith(`${iconFolder}/`),
  )

// What the owner hid comes after all others, however well it matches. It looks different, so it
// needs no title.
const hiddenFiles = { name: 'Hidden', rank: 1, header: () => document.createElement('span') }

// The start of the name matches best, until a slash asks for a path.
function suggestFile(entry: Entry, query: string, hidden: boolean, prefix = ''): Suggestion {
  const { name, folder, icon } = describeFile(entry)
  const searched = query.includes('/') ? join(folder, name) : folder ? `${name} ${folder}` : name
  return {
    // Only this is compared with what is typed.
    label: prefix + oneForm(searched),
    displayLabel: name,
    detail: folder || undefined,
    icon,
    ...(hidden && { section: hiddenFiles, className: 'file-hidden' }),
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
  const hides = hiddenNow(entries)
  for (const entry of entries) {
    if (entry.deleted || entry.kind !== 'note' || entry.path === path) continue
    options.push({ ...suggestFile(entry, match.text, hides(entry), '@'), apply: noteLink(path, entry.path) })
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
      const hides = hiddenNow(entries)
      for (const entry of linkable(entries, doc))
        options.push({
          ...suggestFile(entry, query, hides(entry)),
          boost: entry.kind === first ? 1 : 0,
          apply: wikiTarget(entry, doc.path, entries) + close,
        })
      return { from, options, validFor: sameSearch(query, /^[^\[\]\n#|]*$/) }
    } else {
      const name = query.slice(0, hash)
      const matches = name ? resolve(name, true, doc.path, entries) : [doc]
      if (matches.length !== 1 || matches[0].kind !== 'note') return null
      let text: string
      try {
        const own = matches[0].id === doc.id
        text = own ? wholeNote(context.state).doc.toString() : (await read(matches[0].id)).text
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
    icons: false,
    optionClass: ({ className }: Suggestion) => className ?? '',
    addToOptions: [
      {
        render: ({ icon: name, emoji }: Suggestion) => {
          if (emoji) {
            const glyph = document.createElement('span')
            glyph.className = 'cm-completionEmoji'
            glyph.setAttribute('aria-hidden', 'true')
            glyph.textContent = emoji
            return glyph
          }
          return name ? icon(name) : null
        },
        position: 20,
      },
    ],
  })
}
