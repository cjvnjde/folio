import { boxIn, lineBoxes } from '../parts/boxes'
import { partBoxes } from '../parts/partFrames'
import type { PartMark } from '../parts/partMarks'
import { placesOf, rangeIn, textOf, type Found, type PartText } from './documentWords'

// What is marked in an Office file or an e-book. The words of the chat have boxes with their
// numbers, as in a PDF. Words that someone looks for can be very many, so the browser colors them.

interface Marks {
  found?: Found[]
  current?: Found
  /** Words that something leads to, in one part. */
  sought?: { part: number; words: string }
  /** What the chat points at, with the part that it is in if that is known. */
  parts: { part: PartMark; at?: number }[]
  lit?: string
}

const names = ['doc-found', 'doc-current', 'doc-sought']

/** Marks what is on the page now. The answer takes the colors away. */
export function markDocument(host: HTMLElement, layer: HTMLElement, marks: Marks) {
  const { found = [], current, sought, parts, lit } = marks
  const texts = new Map<number, PartText>()
  const elements = new Map(
    [...host.querySelectorAll<HTMLElement>('[data-part-at]')].map((one) => [Number(one.dataset.partAt), one]),
  )
  const textAt = (at: number) => {
    const element = elements.get(at)
    if (element && !texts.has(at)) texts.set(at, textOf(element))
    return texts.get(at)
  }
  const rangesOf = (at: number, places: (text: string) => [number, number][]) => {
    const text = textAt(at)
    return text ? places(text.text).flatMap(([from, to]) => rangeIn(text, from, to) ?? []) : []
  }

  const colored: Range[][] = names.map(() => [])
  for (const one of found) {
    const text = textAt(one.part)
    const range = text && rangeIn(text, one.from, one.to)
    if (range) colored[one === current ? 1 : 0].push(range)
  }
  layer.replaceChildren()
  const area = host.getBoundingClientRect()
  let isAsked = false
  for (const { part, at } of parts) {
    let range: Range | undefined
    for (const one of at === undefined ? elements.keys() : [at])
      if ((range = rangesOf(one, (text) => placesOf(text, part.quote).slice(0, 1))[0])) break
    if (!range) continue
    isAsked ||= at === sought?.part && part.quote === sought?.words
    const boxes = lineBoxes(range.getClientRects?.() ?? []).map((line) => boxIn(area, line))
    layer.append(...partBoxes(part, boxes, lit))
  }
  if (sought && !isAsked) colored[2] = rangesOf(sought.part, (text) => placesOf(text, sought.words))

  if (typeof Highlight === 'undefined') return
  for (const [index, name] of names.entries())
    if (colored[index].length) CSS.highlights.set(name, new Highlight(...colored[index]))
  return () => names.forEach((name) => CSS.highlights.delete(name))
}

/** The part of the chat below a point of the screen, by its `partKey`. */
export function partUnder(layer: HTMLElement, x: number, y: number) {
  for (const box of layer.querySelectorAll<HTMLElement>('[data-part]')) {
    const { left, right, top, bottom } = box.getBoundingClientRect()
    if (x >= left && x <= right && y >= top && y <= bottom) return box.dataset.part
  }
}
