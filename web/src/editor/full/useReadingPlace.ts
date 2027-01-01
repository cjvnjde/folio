import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { DocumentView } from '../../api'
import { actsSoFar } from '../../lib/ownerActs'
import type { FullView } from '../parts/fullView'
import { rangeIn, rangesOf, textOf, type Found, type Sought } from './documentWords'
import type { DocumentPictures } from './documentPictures'
import { samePart } from './documentPlace'
import { keepPlace, keptPart } from './keptPlace'

/** Where to go in the text. */
interface Target {
  /** The part, from 0. */
  part: number
  /** How far down in it, from 0 to 1. */
  down?: number
  /** So many pixels below its beginning, for a place that only moved with new content. */
  below?: number
  sought?: Sought
  found?: Found
}

interface Place {
  /** What the numbers below are for. */
  view: DocumentView
  /** The part that shows, or the one at the top, from 0. */
  at: number
  target?: Target
  /** The words that something led to. They are marked until someone looks for others. */
  sought?: Sought & { part: number }
}

/** What the chat covers of the page, and a little more. */
export const spaceBelow = (element: Element) => parseFloat(getComputedStyle(element).scrollPaddingBottom) || 0
/** What the header covers of it. */
const spaceAbove = (element: Element) => parseFloat(getComputedStyle(element).scrollPaddingTop) || 0

/**
 * Where someone reads in a Word file, slides or an e-book: the part that shows, or the one at the
 * top where all are below each other, and how far down. It takes them to other places, and keeps
 * where they stopped. `main` is what scrolls, with the `text` in it.
 */
export function useReadingPlace({
  page,
  id,
  view,
  paged,
  pictures,
}: {
  page: FullView
  id: string
  view: DocumentView
  /** One part shows at a time. */
  paged: boolean
  /** The text is there together with them. */
  pictures?: DocumentPictures
}) {
  const main = useRef<HTMLDivElement>(null)
  const text = useRef<HTMLDivElement>(null)
  const elementOf = (part: number) => text.current?.querySelector<HTMLElement>(`[data-part-at="${part}"]`)
  const { length } = view.parts
  const [last, setPlace] = useState<Place>(() => ({ view, at: keptPart(id, length)?.part ?? 0 }))
  // The page still has the old content, so it tells where the reader is.
  const place = last.view === view ? last : inNewContent(last)
  if (place !== last) setPlace(place)
  const { at, target, sought } = place

  /** The part at the top of the page, and how many pixels of it are above that. */
  function measure(at: number) {
    const { scrollTop } = main.current!
    if (paged) return { part: at, below: scrollTop }
    const top = scrollTop + spaceAbove(main.current!)
    let part = 0
    for (const element of text.current!.querySelectorAll<HTMLElement>('[data-part-at]'))
      if (element.offsetTop <= top + 24) part = Number(element.dataset.partAt)
    return { part, below: top - (elementOf(part)?.offsetTop ?? top) }
  }
  function inNewContent({ view: last, at, sought }: Place): Place {
    const nearest = (part: number) => Math.max(0, Math.min(part, length - 1))
    const { part, below } = measure(at)
    const now = samePart(last, view, part)
    const soughtIn = sought && samePart(last, view, sought.part)
    // Who is at the very beginning also sees what is new there.
    const isFirst = !paged && !main.current!.scrollTop
    return {
      view,
      at: (isFirst && at === part ? undefined : samePart(last, view, at)) ?? nearest(at),
      target: isFirst ? undefined : { part: now ?? nearest(part), below: now === undefined ? 0 : below },
      sought: soughtIn === undefined ? undefined : { ...sought!, part: soughtIn },
    }
  }

  function move(target: Target) {
    const { part, sought } = target
    setPlace(({ view }) => ({ view, at: part, target, sought: sought && { ...sought, part } }))
  }
  // It moves by itself while it goes to where it was left. That is no choice of the reader.
  const taken = useRef<number>(undefined)
  function goBack() {
    const kept = keptPart(id, length)
    if (!kept) return
    taken.current = actsSoFar()
    move(kept)
  }
  function goTo(target: Target) {
    taken.current = undefined
    move(target)
  }
  function turnTo(part: number) {
    if (part < 0 || part >= length) return
    goTo({ part })
    keepPlace(id, part + 1, 0)
  }

  // The page got wider or narrower, and the slides are in another order now.
  const wasPaged = useRef(paged)
  const stay = useEffectEvent(() => move({ part: at }))
  useLayoutEffect(() => {
    if (wasPaged.current !== paged) stay()
    wasPaged.current = paged
  }, [paged])

  // Children have drawn what they have by now.
  useLayoutEffect(() => {
    const { current } = main
    const element = target && elementOf(target.part)
    if (!current || !element) return
    const { found, sought, down = 0, below } = target
    const range = found
      ? rangeIn(textOf(element), found.from, found.to)
      : sought && rangesOf(textOf(element), sought)[0]
    const top = spaceAbove(current)
    if (below !== undefined) {
      taken.current = actsSoFar()
      current.scrollTop = paged ? below : element.offsetTop - top + below
      return
    }
    if (!range) {
      current.scrollTop = paged
        ? down * current.scrollHeight
        : element.offsetTop - top + down * element.offsetHeight
      return
    }
    const area = current.getBoundingClientRect()
    const place = range.getBoundingClientRect()
    const free = area.bottom - spaceBelow(current)
    if (place.top < area.top + top || place.bottom > free)
      current.scrollTop += place.top - area.top - Math.max(top, area.height / 3)
    // Its pictures have their places from the start, so nothing moves it afterwards.
  }, [target, paged, pictures])

  const stopped = useEffectEvent(() => {
    const { part, below } = measure(at)
    setPlace((place) => (place.at === part ? place : { ...place, at: part }))
    const { current } = main
    const element = elementOf(part)
    if (!current || !element || taken.current === actsSoFar()) return
    const down = below / (paged ? current.scrollHeight : element.offsetHeight)
    keepPlace(id, part + 1, Math.max(0, down))
  })
  useEffect(() => {
    const ended = new AbortController()
    let later = 0
    const scrolled = () => {
      clearTimeout(later)
      later = window.setTimeout(() => stopped(), 150)
    }
    main.current!.addEventListener('scroll', scrolled, { passive: true, signal: ended.signal })
    return () => {
      ended.abort()
      clearTimeout(later)
    }
  }, [])
  useLayoutEffect(() => {
    page.focus = () => (main.current ?? page.element).focus({ preventScroll: true })
  }, [page])
  const forget = () => setPlace((place) => ({ ...place, sought: undefined }))
  return { main, text, at, sought, goBack, goTo, turnTo, forget }
}
