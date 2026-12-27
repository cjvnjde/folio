import type { SyntaxNode, Tree } from '@lezer/common'
import type { Entry } from '../api'
import { mediaLine, markdownSupport } from '../markdown/grammar'
import { isInert, linkUrl } from '../markdown/nodes'
import type { Patch } from '../markdown/passages'
import { isDictated } from '../vault/dictated'
import { linkTarget, resolve } from '../vault/links'

// Where a recording and its text go in a note that may have changed since, or that
// nobody has open. Nothing here replaces anything: each patch only adds.

/** A spot in a note, by the text around it. */
export interface Place {
  at: number
  before: string
  after: string
}

const context = 64

export const placeIn = (text: string, at: number): Place => ({
  at,
  before: text.slice(Math.max(0, at - context), at),
  after: text.slice(at, at + context),
})

// The only position of some words, or -1.
function only(text: string, words: string) {
  const at = words.trim() ? text.indexOf(words) : -1
  return at < 0 || text.indexOf(words, at + 1) >= 0 ? -1 : at
}

/** Finds the spot again. What was around it can be gone, and then it is the end of the note. */
export function findPlace(text: string, { at, before, after }: Place) {
  if (at <= text.length && text.slice(0, at).endsWith(before) && text.startsWith(after, at)) return at
  const both = only(text, before + after)
  if (both >= 0) return both + before.length
  const left = only(text, before)
  if (left >= 0) return left + before.length
  const right = only(text, after)
  return right < 0 ? text.length : right
}

const parse = (text: string) => markdownSupport.language.parser.parse(text)
const isContainer = (name: string) => /^(?:Document|Blockquote|(?:Bullet|Ordered)List|ListItem)$/.test(name)

// The paragraph, table or other block at a position that has no blocks in it.
function blockAt(node: SyntaxNode) {
  while (node.parent && !isContainer(node.parent.name)) node = node.parent
  return node
}

// Blocks of their own below a position, inside the same quote or list item.
function below(text: string, from: number, end: number, blocks: string[], prefix: string): Patch {
  const eol = /\r?\n/.exec(text)?.[0] ?? '\n'
  const line = eol + prefix
  const blank = eol + prefix.trimEnd()
  const written = blocks.map((block) => block.split('\n').join(line))
  const start = text.lastIndexOf('\n', from - 1) + 1
  const empty = !text.slice(start, end).trim()
  // The end of the line before, when the block goes on an empty one.
  const above = empty && start > 0 && text.slice(text.lastIndexOf('\n', start - 2) + 1, start).trim()
  // The line below must not become a part of the new text. An item of the same list can't.
  const [, marks = '', next = ''] = /^\r?\n([ \t]*(?:>[ \t]?)*)(.*)/.exec(text.slice(end)) ?? []
  const quoted = marks.includes('>') === prefix.includes('>')
  const item = !!prefix && /^(?:[-+*]|\d{1,9}[.)])[ \t]/.test(next)
  const apart = quoted ? !!next.trim() && !item : marks.includes('>') || !!next.trim()
  const lead = empty ? (above ? eol : '') : blank + line
  return {
    from: end,
    to: end,
    quote: '',
    replacement: lead + written.join(blank + line) + (apart ? blank : ''),
  }
}

/** Adds the link to a recording or a picture at its place, on a line of its own. */
export function addEmbed(text: string, place: Place, link: string): Patch {
  const at = findPlace(text, place)
  const node = parse(text).resolveInner(at, -1)
  const block = isContainer(node.name) ? undefined : blockAt(node)
  // Never inside code, a table or a sentence. In a list it stays in its item.
  const end = lineEnd(text, Math.max(at, block?.to ?? at))
  return below(text, end, end, [link], block ? prefixOf(text, block) : '')
}

// What text can be written in, up to the whole note.
const flowing =
  /^(?:Document|Blockquote|(?:Bullet|Ordered)List|ListItem|Task|Paragraph|(?:ATX|Setext)Heading\d|(?:Strong)?Emphasis|Strikethrough|Underline|Highlight)$/

/** Whether spoken words can go on right here: in a line of text, and never in code, a table or a link. */
export function goesOn(tree: Tree, text: string, at: number) {
  const start = text.lastIndexOf('\n', at - 1) + 1
  const line = text.slice(start, lineEnd(text, at))
  // An empty line may need another one around it.
  if (!line.trim() || mediaLine.test(line.replace(/^[ \t]*(?:>[ \t]?)*/, ''))) return false
  for (const side of [-1, 1] as const)
    for (let node: SyntaxNode | null = tree.resolveInner(at, side); node; node = node.parent) {
      const { name, from, to, parent } = node
      if (flowing.test(name)) continue
      const own = !!parent && isContainer(parent.name)
      if (own ? from <= at && at <= to : from < at && at < to) return false
    }
  return true
}

/** Adds the mark of a recording where its words will go: in the line, or as a line of its own. */
export function addMark(text: string, place: Place, link: string): Patch {
  const at = findPlace(text, place)
  if (!goesOn(parse(text), text, at)) return addEmbed(text, place, link)
  const replacement = spaced(text.slice(0, at), link, text.slice(at))
  return { from: at, to: at, quote: '', replacement }
}

const lineEnd = (text: string, at: number) => {
  const end = text.slice(at).search(/\r?\n|$/)
  return at + end
}

// Whatever starts the line of a block in a list or a quote, for the lines below it.
function prefixOf(text: string, block: SyntaxNode) {
  const start = text.lastIndexOf('\n', block.from - 1) + 1
  return text.slice(start, block.from).replace(/[^>\s]/g, ' ')
}

// The players and marks of recordings in a note.
function recordings(tree: Tree, text: string, path: string, entries: Entry[]) {
  const found: { node: SyntaxNode; id: string }[] = []
  tree.iterate({
    enter(ref) {
      if (isInert(ref.name)) return false
      const wiki = ref.name === 'WikiEmbed'
      if (!wiki && ref.name !== 'Image' && ref.name !== 'Link') return
      const { node } = ref
      const url = wiki ? undefined : linkUrl(node)
      if (!wiki && !url) return
      if (ref.name === 'Link') {
        const [open, close] = node.getChildren('LinkMark')
        if (!isDictated(text.slice(open.to, close.from), linkTarget(text.slice(url!.from, url!.to), false)))
          return
      }
      const written = url ? text.slice(url.from, url.to) : text.slice(node.from + 3, node.to - 2)
      const matches = resolve(linkTarget(written, wiki), wiki, path, entries)
      if (matches.length === 1) found.push({ node, id: matches[0].id })
    },
  })
  return found
}

/**
 * Adds the words of a recording in front of its mark or below its player. Gives nothing if
 * neither is in the note any more.
 */
export function addWords(
  note: { text: string; path: string },
  entries: Entry[],
  asset: string,
  words: string,
): Patch | undefined {
  const { text, path } = note
  const found = recordings(parse(text), text, path, entries).filter(({ id }) => id === asset)
  const embed = (found.find(({ node }) => node.name === 'Link') ?? found[0])?.node
  if (!embed) return
  const block = blockAt(embed)
  const prefix = prefixOf(text, block)
  const blocks = paragraphs(words).map(asMarkdown)
  if (embed.name === 'Link') {
    const { from } = embed
    const eol = /\r?\n/.exec(text)?.[0] ?? '\n'
    const line = eol + prefix
    // A heading is one line.
    const apart = block.name.includes('Heading') ? ' ' : eol + prefix.trimEnd() + line
    const said = blocks.map((one) => one.split('\n').join(line)).join(apart)
    return { from, to: from, quote: '', replacement: spaced(text.slice(0, from), said, '') + ' ' }
  }
  // Other recordings can be on the next lines of the same paragraph.
  const start = Math.max(block.from, text.lastIndexOf('\n', embed.from - 1) + 1)
  const own = lineEnd(text, embed.to)
  const alone = mediaLine.test(text.slice(start, own).replace(/^[ \t]*(?:>[ \t]?)*/, ''))
  const end = alone ? own : lineEnd(text, block.to)
  return below(text, embed.from, end, blocks, prefix)
}

// Longer than this, a paragraph is hard to read.
const readable = 480

/** Breaks a long text at the ends of sentences. Lines that the provider made stay. */
export function paragraphs(words: string) {
  const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' })
  return words.split(/\s*\n\s*/).flatMap((line) => {
    const parts: string[] = []
    for (const { segment } of sentences.segment(line.trim())) {
      const last = parts.at(-1)
      // A short rest stays with the sentences before it.
      if (last === undefined || last.length + segment.length > readable) parts.push(segment)
      else parts[parts.length - 1] += segment
    }
    const rest = parts.length > 1 && parts.at(-1)!.length < 80 ? parts.pop() : ''
    if (rest) parts[parts.length - 1] += rest
    return parts.map((part) => part.trim()).filter(Boolean)
  })
}

/** Joins what was said before and after a cut. */
export function join(before: string, after: string) {
  if (!before || !after) return before || after
  // A sentence that goes on after the cut has no full stop there.
  const goesOn = /^\p{Ll}/u.test(after)
  return `${goesOn ? before.replace(/(?:\.{1,3}|…)$/u, '') : before} ${after}`
}

/** Words with the spaces that they need between what is before and after them. */
export function spaced(before: string, words: string, after: string) {
  const lead = /\S$/.test(before) && !/[([{"'“‘/-]$/.test(before) ? ' ' : ''
  const trail = /^[^\s.,;:!?)\]}"'”’]/.test(after) ? ' ' : ''
  return lead + words + trail
}

/** Spoken words as Markdown that shows them just as they are. */
export function asMarkdown(words: string) {
  return words
    .replace(
      /[\\`*[]|<(?=[a-z/!?])|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])|~(?=~)|=(?==)|%(?=%)|\{(?=\{)/giu,
      '\\$&',
    )
    .replace(/(?<![\p{L}\p{N}])#(?=[\p{L}\p{N}\p{So}_-])|\$(?=[^$]*\S\$(?!\d))|&(?=#?\w+;)/gu, '\\$&')
    .replace(/^(?:>|[-+](?=\s|$)|#{1,6}(?=\s|$)|[-=]+$)/, '\\$&')
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
}
