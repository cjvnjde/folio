import type { DocumentView } from '../../api'
import { escaped } from '../../lib/text'
import { findWords, readLetters } from './paperWords'

// Words in an Office file or an e-book. A part that is not on the page has the same text there
// as in its HTML, so a place in one is a place in the other.

/** Between two blocks. No words go on there, unless they were selected over both. */
const gap = '\u0001'
const blocks =
  'p, h1, h2, h3, h4, h5, h6, li, tr, td, th, pre, blockquote, dt, dd, figcaption, caption, div, br, hr'
// Buttons over a picture and other things that are not of the file.
const beside = '.fr-embed, [data-beside]'

export interface PartText {
  text: string
  /** The nodes of it, each with its place in the text. */
  nodes: { node: Text; from: number }[]
}

export function textOf(root: Node): PartText {
  const nodes: PartText['nodes'] = []
  let text = ''
  // One between two blocks, however many elements are around them.
  const end = () => {
    if (text && !text.endsWith(gap)) text += gap
  }
  const visit = (node: Node) => {
    if (node instanceof Text) {
      nodes.push({ node, from: text.length })
      text += node.data
      return
    }
    const element = node instanceof Element ? node : undefined
    if (element?.matches(beside)) return
    const apart = element?.matches(blocks)
    if (apart) end()
    node.childNodes.forEach(visit)
    if (apart) end()
  }
  visit(root)
  return { text, nodes }
}

/** The text of a part as `textOf` reads it on the page. */
export function textOfPart({ name, html = '', notes = '' }: DocumentView['parts'][number], named: boolean) {
  const template = document.createElement('template')
  template.innerHTML = (named ? '<h2></h2>' : '') + html + notes
  if (named) template.content.firstElementChild!.textContent = name ?? ''
  return textOf(template.content).text
}

// The texts of the parts, each read once someone looks for words in it.
const read = new WeakMap<DocumentView, string[]>()
export function* textsOf(view: DocumentView) {
  let texts = read.get(view)
  if (!texts) read.set(view, (texts = []))
  for (const [index, part] of view.parts.entries())
    yield (texts[index] ??= textOfPart(part, view.format === 'pptx' && !!part.name))
}

/** Where a stretch of the text is on the page. */
export function rangeIn({ nodes }: PartText, from: number, to: number) {
  const at = (offset: number, end: boolean) => {
    // The last one that begins before it. There can be very many of them.
    let [low, high] = [0, nodes.length]
    while (high - low > 1) {
      const middle = (low + high) >> 1
      if (nodes[middle].from < offset + (end ? 0 : 1)) low = middle
      else high = middle
    }
    const { node, from } = nodes[low]
    return [node, Math.min(Math.max(0, offset - from), node.length)] as const
  }
  if (!nodes.length) return
  const range = document.createRange()
  range.setStart(...at(from, false))
  range.setEnd(...at(to, true))
  return range
}

const mostFound = 100_000

/** Finds words in any case, in both forms of a letter with an accent, however they are broken into lines. */
export function wordsPattern(words: string) {
  const pieces = words.trim().split(/\s+/).filter(Boolean)
  const inForms = (piece: string) =>
    `(?:${[...new Set([piece.normalize('NFC'), piece.normalize('NFD')])].map(escaped).join('|')})`
  return pieces.length ? new RegExp(pieces.map(inForms).join(`[\\s${gap}]+`), 'giu') : undefined
}

type Place = [from: number, to: number]

/** Where some words are together in a text. */
function together(text: string, words: string) {
  const pattern = wordsPattern(words)
  const places: Place[] = []
  if (pattern)
    for (const { index, 0: match } of text.matchAll(pattern)) {
      places.push([index, index + match.length])
      if (places.length >= mostFound) break
    }
  return places
}

/** The words of a search that count by themselves. */
const single = (words: string) => words.split(/\s+/).filter(({ length }) => length > 1)

/**
 * All places of words that someone searched for. If they are not there together, it is where each
 * of them is.
 */
export function placesOf(text: string, words: string): Place[] {
  const places = together(text, words)
  if (places.length) return places
  return single(words)
    .flatMap((word) => together(text, word))
    .toSorted(([a], [b]) => a - b)
}

/** Words that something leads to: a quote, or what someone searched for. */
export interface Sought {
  words: string
  searched?: boolean
}

/**
 * Where such words are on the page. A quote has one place. It counts by its letters alone if it is
 * not there as it is written, as in a PDF: who quotes often writes other quotation marks.
 */
export function rangesOf(part: PartText, { words, searched }: Sought): Range[] {
  const { text, nodes } = part
  const places = searched ? placesOf(text, words) : together(text, words).slice(0, 1)
  if (places.length || searched) return places.flatMap(([from, to]) => rangeIn(part, from, to) ?? [])
  const letters = readLetters(nodes.map(({ node }) => node.data))
  return findWords(letters, words).map(({ from, to }) => {
    const range = document.createRange()
    range.setStart(nodes[from[0]].node, from[1])
    range.setEnd(nodes[to[0]].node, to[1])
    return range
  })
}

/** The first part that has such words. `texts` are read one after the other, as few as it takes. */
export function partWith(texts: Iterable<string>, { words, searched }: Sought): number | undefined {
  let other: number | undefined
  let part = 0
  for (const text of texts) {
    if (together(text, words).length) return part
    if (other === undefined)
      if (searched ? placesOf(text, words).length : findWords(readLetters([text]), words).length) other = part
    part++
  }
  return other
}

export interface Found {
  /** The part that has it, from 0. */
  part: number
  /** The stretch of its text, or the row and the column of a cell. */
  from: number
  to: number
}

/** All places of some words. `texts` are read one after the other, as few as it takes. */
export function findInTexts(texts: Iterable<string>, words: string): Found[] {
  const pattern = wordsPattern(words)
  const found: Found[] = []
  let part = 0
  if (pattern)
    for (const text of texts) {
      for (const { index, 0: match } of text.matchAll(pattern)) {
        found.push({ part, from: index, to: index + match.length })
        if (found.length >= mostFound) return found
      }
      part++
    }
  return found
}

/** The first cell with such words, of one sheet or of all. */
export function cellWith(view: DocumentView, { words, searched }: Sought, sheet?: number): Found | undefined {
  for (const one of searched ? [words, ...single(words)] : [words]) {
    const found = findInSheets(view, one).find(({ part }) => sheet === undefined || part === sheet)
    if (found) return found
  }
}

/** All cells of the sheets that have some words. */
export function findInSheets({ parts }: DocumentView, words: string): Found[] {
  const pattern = wordsPattern(words)
  const found: Found[] = []
  if (pattern)
    for (const [part, { rows = [] }] of parts.entries())
      for (const [from, { cells }] of rows.entries())
        for (const [to, cell] of cells.entries())
          if (cell.search(pattern) >= 0) {
            found.push({ part, from, to })
            if (found.length >= mostFound) return found
          }
  return found
}
