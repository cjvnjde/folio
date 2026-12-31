import type { DocumentView } from '../../api'
import { escaped } from '../../lib/text'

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

/** Finds words in any case, however they are broken into lines. */
export function wordsPattern(words: string) {
  const pieces = words.trim().split(/\s+/).filter(Boolean)
  return pieces.length ? new RegExp(pieces.map(escaped).join(`[\\s${gap}]+`), 'giu') : undefined
}

/**
 * Where some words are in a text. If they are not there together, as after a search for several
 * words, it is where each of them is.
 */
export function placesOf(text: string, words: string): [from: number, to: number][] {
  const find = (words: string) => {
    const pattern = wordsPattern(words)
    const places: [from: number, to: number][] = []
    if (pattern)
      for (const { index, 0: match } of text.matchAll(pattern)) {
        places.push([index, index + match.length])
        if (places.length >= mostFound) break
      }
    return places
  }
  const together = find(words)
  if (together.length) return together
  return words
    .split(/\s+/)
    .filter(({ length }) => length > 1)
    .flatMap(find)
    .toSorted(([a], [b]) => a - b)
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
