import { useEffect, useLayoutEffect, useMemo, useState, type RefObject } from 'react'
import type { DocumentView } from '../../api'
import { boxIn, lineBoxes } from '../parts/boxes'
import { partBoxes } from '../parts/partFrames'
import { usePartMarks, type PartMark } from '../parts/partMarks'
import type { DocumentPictures } from './documentPictures'
import { partAt } from './documentPlace'
import { rangeIn, rangesOf, textOf, type Found, type PartText, type Sought } from './documentWords'
import type { Search } from './useDocumentSearch'

// What is marked in an Office file or an e-book. The words of the chat have boxes with their
// numbers, as in a PDF. Words that someone looks for can be very many, so the browser colors them.

interface Marks {
  found?: Found[]
  current?: Found
  /** Words that something leads to, in one part. */
  sought?: Sought & { part: number }
  /** What the chat points at, with the part that it is in if that is known. */
  parts: { part: PartMark; at?: number }[]
  lit?: string
}

const names = ['doc-found', 'doc-current', 'doc-sought']

/** Marks what is on the page now. The answer takes the colors away. */
function markDocument(host: HTMLElement, layer: HTMLElement, marks: Marks) {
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
  const find = (at: number, sought: Sought) => {
    const text = textAt(at)
    return text ? rangesOf(text, sought) : []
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
    let ranges: Range[] = []
    for (const one of at === undefined ? elements.keys() : [at])
      if ((ranges = find(one, { words: part.quote })).length) break
    if (!ranges.length) continue
    isAsked ||= at === sought?.part && part.quote === sought?.words
    const boxes = ranges
      .flatMap((range) => lineBoxes(range.getClientRects?.() ?? []))
      .map((line) => boxIn(area, line))
    layer.append(...partBoxes(part, boxes, lit))
  }
  if (sought && !isAsked) colored[2] = find(sought.part, sought)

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

/** So many matches before and after the current one have a color. A single letter can have very many. */
const mostColored = 2500

/** Keeps the marks in the text and in the layer above it up to date. */
export function useDocumentMarks(
  text: RefObject<HTMLElement | null>,
  layer: RefObject<HTMLElement | null>,
  {
    id,
    view,
    search,
    sought,
    only,
    narrow,
    pictures,
  }: {
    id: string
    view: DocumentView
    search?: Search
    /** Words that something led to. */
    sought?: Marks['sought']
    // These decide what the page has.
    /** The part that shows, if it is the only one. */
    only?: number
    narrow: boolean
    pictures?: DocumentPictures
  },
) {
  const { parts, onPage: lit } = usePartMarks()
  const asked = useMemo(() => parts.filter(({ file, quote }) => file === id && quote), [parts, id])
  const [size, setSize] = useState(0)
  useEffect(() => {
    const observer = new ResizeObserver(() => setSize((size) => size + 1))
    observer.observe(text.current!)
    return () => observer.disconnect()
  }, [text])
  useLayoutEffect(
    () =>
      markDocument(text.current!, layer.current!, {
        found: search?.matches.slice(Math.max(0, search.current - mostColored), search.current + mostColored),
        current: search?.matches[search.current],
        sought,
        parts: asked.map((part) => ({ part, at: partAt(view, part) })),
        lit,
      }),
    [text, layer, view, only, narrow, pictures, search, sought, asked, lit, size],
  )
}
