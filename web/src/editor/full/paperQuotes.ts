import { isolateHistory } from '@codemirror/commands'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import type { Entry } from '../../api'
import { enclosing, linkUrl } from '../../markdown/nodes'
import { plainText } from '../../markdown/plain'
import { titleWords } from '../../markdown/quotes'
import { linkTarget, resolve } from '../../vault/links'
import { basename, relative } from '../../vault/paths'
import { roomFor } from '../text/newBlock'
import { treeTo } from '../text/syntax'

// What is marked in a PDF are the quotes that the note has from it. They are Markdown, so they
// stay readable without Folio, and the assistant can read and write them too.

export interface PaperQuote {
  words: string
  page?: number
}

/** The note, and the files that its links can lead to. */
export interface Around {
  path: string
  entries: Entry[]
}

interface Use {
  quote?: PaperQuote
  /** Where the link or the picture is. */
  from: number
  to: number
  /** The quote around it, if there is one. */
  block?: SyntaxNode
  /** Where the block of the note ends that it is in. */
  end: number
}

/** The outermost block that something is in. */
function blockOf(node: SyntaxNode) {
  while (node.parent?.parent) node = node.parent
  return node
}

/** Where the note shows a file, links to it or quotes it. */
function usesOf(state: EditorState, file: string, { path, entries }: Around) {
  const uses: Use[] = []
  const read = (from: number, to: number) => state.sliceDoc(from, to)
  // The words of a quote that belong to a link are those between it and the link before it.
  let last = 0
  treeTo(state, state.doc.length).iterate({
    enter({ name, from, to, node }) {
      const wiki = name === 'Wiki' || name === 'WikiEmbed'
      const url = name === 'Link' || name === 'Image' ? linkUrl(node) : undefined
      if (!wiki && !url) return
      const target = wiki
        ? linkTarget(read(from + (name === 'Wiki' ? 2 : 3), to - 2), true)
        : linkTarget(read(url!.from, url!.to), false)
      const [entry, other] = resolve(target, wiki, path, entries)
      if (entry?.id !== file || other) return
      const page = Number(/#page=(\d+)$/.exec(target)?.[1]) || undefined
      const block = enclosing(node, (name) => name === 'Blockquote')
      const title = node.getChild('LinkTitle')
      const words = title
        ? titleWords(read(title.from, title.to))
        : block && plainText(read(Math.max(block.from, last), from))
      last = to
      uses.push({
        quote: words?.trim() && !/Image|Embed/.test(name) ? { words, page } : undefined,
        from,
        to,
        block: block ?? undefined,
        end: blockOf(node).to,
      })
    },
  })
  return uses
}

/** What the note quotes from a file. */
export const quotesFrom = (state: EditorState, file: string, around: Around) =>
  usesOf(state, file, around).flatMap(({ quote }) => quote ?? [])

const findQuote = (state: EditorState, file: string, { words, page }: PaperQuote, around: Around) =>
  usesOf(state, file, around).find(({ quote }) => quote?.words === words && quote.page === page)

/** Where a quote is in the note, with the link to its page. */
export function placeOfQuote(state: EditorState, file: string, quote: PaperQuote, around: Around) {
  const use = findQuote(state, file, quote, around)
  return use && { from: use.block?.from ?? use.from, to: use.to }
}

/**
 * The change that takes a quote out of the note, as long as it is as Folio adds it: a block of its
 * own, with the words and the link below them. Otherwise something else would go with it.
 */
export function removalOfQuote(state: EditorState, file: string, quote: PaperQuote, around: Around) {
  const use = findQuote(state, file, quote, around)
  const block = use?.block
  if (!block || block.parent?.parent || state.sliceDoc(use.to, block.to).trim()) return
  const inside = usesOf(state, file, around).filter(({ from, to }) => from >= block.from && to <= block.to)
  const others = block.getChildren('Paragraph').length > 1 || inside.length > 1
  if (others || plainText(state.sliceDoc(block.from, use.from)).trim() !== quote.words.trim()) return
  // The empty line before it goes too.
  const first = state.doc.lineAt(block.from)
  const before = first.number > 1 ? state.doc.line(first.number - 1) : undefined
  const from = before && !before.length ? before.from : first.from
  const to = state.doc.lineAt(block.to).to
  return { from, to: Math.min(state.doc.length, to + 1) }
}

/** Keeps words as they are where Markdown would take some of their signs for its own. */
const literal = (text: string) =>
  text
    .replace(/[\\`*_[\]<>#$~]|==/g, '\\$&')
    .replace(/^(\d+)(?=[.)]\s)/, '$1\\')
    .replace(/^[-+](?=\s)/, '\\$&')

/** Quotes words of a PDF in the note: below the last ones from there, or else below the PDF. */
export function addQuote(note: EditorView, { id, path }: Entry, { words, page }: PaperQuote, around: Around) {
  const { state } = note
  const uses = usesOf(state, id, around)
  const place = uses.findLast(({ quote }) => quote) ?? uses[0]
  const at = place ? state.doc.lineAt(place.end).to : state.doc.length
  const line = state.doc.lineAt(at)
  const { prefix } = roomFor(state, at)
  const last = line.number === state.doc.lines
  // It ends like the note did, or keeps apart from what follows.
  const suffix = (last ? !line.length : state.doc.line(line.number + 1).length) ? '\n' : ''
  const name = literal(basename(path).replace(/\.[^.]+$/, ''))
  const link = `[${name}, page ${page}](${relative(around.path, path)}#page=${page})`
  note.dispatch({
    changes: { from: at, insert: `${prefix}> ${literal(words)}\n> ${link}${suffix}` },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.insert',
  })
}
