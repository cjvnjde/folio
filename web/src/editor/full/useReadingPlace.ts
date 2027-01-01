import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { DocumentView } from '../../api'
import { actsSoFar } from '../../lib/ownerActs'
import type { FullView } from '../parts/fullView'
import { rangeIn, rangesOf, textOf, type Found, type Sought } from './documentWords'
import type { DocumentPictures } from './documentPictures'
import { keepPlace, keptPart } from './keptPlace'

/** Where to go in the text. */
interface Target {
  /** The part, from 0. */
  part: number
  /** How far down in it, from 0 to 1. */
  down?: number
  sought?: Sought
  found?: Found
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
  view: { parts },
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
  const [at, setAt] = useState(() => keptPart(id, parts.length)?.part ?? 0)
  const [target, setTarget] = useState<Target>()
  // The words that something led to. They are marked until someone looks for others.
  const [sought, setSought] = useState<Sought & { part: number }>()
  const elementOf = (part: number) => text.current?.querySelector<HTMLElement>(`[data-part-at="${part}"]`)

  function move(target: Target) {
    setAt(target.part)
    setTarget(target)
    setSought(target.sought && { ...target.sought, part: target.part })
  }
  // It moves by itself while it goes to where it was left. That is no choice of the reader.
  const taken = useRef<number>(undefined)
  function goBack() {
    const kept = keptPart(id, parts.length)
    if (!kept) return
    taken.current = actsSoFar()
    move(kept)
  }
  function goTo(target: Target) {
    taken.current = undefined
    move(target)
  }
  function turnTo(part: number) {
    if (part < 0 || part >= parts.length) return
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
    const { found, sought, down = 0 } = target
    const range = found
      ? rangeIn(textOf(element), found.from, found.to)
      : sought && rangesOf(textOf(element), sought)[0]
    const top = spaceAbove(current)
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

  /** Keeps where the reader stopped. */
  function leave(part: number) {
    const { current } = main
    const element = elementOf(part)
    if (!current || !element || taken.current === actsSoFar()) return
    const down = paged
      ? current.scrollTop / current.scrollHeight
      : (current.scrollTop + spaceAbove(current) - element.offsetTop) / element.offsetHeight
    keepPlace(id, part + 1, Math.max(0, down))
  }
  const stopped = useEffectEvent(() => {
    if (paged) return leave(at)
    const { current } = main
    const top = current!.scrollTop + spaceAbove(current!) + 24
    let part = 0
    for (const element of text.current!.querySelectorAll<HTMLElement>('[data-part-at]'))
      if (element.offsetTop <= top) part = Number(element.dataset.partAt)
    setAt(part)
    leave(part)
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
  return { main, text, at, sought, goBack, goTo, turnTo, forget: () => setSought(undefined) }
}
