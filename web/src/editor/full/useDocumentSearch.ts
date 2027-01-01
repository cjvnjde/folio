import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { DocumentView } from '../../api'
import type { FullView } from '../parts/fullView'
import { samePart } from './documentPlace'
import { findInSheets, findInTexts, textsOf, type Found } from './documentWords'

export interface Search {
  /** What the matches are in. */
  view: DocumentView
  query: string
  matches: Found[]
  current: number
  /** The part that was there when the search began. */
  start: number
}

const find = (view: DocumentView, query: string) =>
  view.format === 'xlsx' ? findInSheets(view, query) : findInTexts(textsOf(view), query)

/** The first match from a part on, or the first of all. */
const firstFrom = (matches: Found[], start: number) =>
  Math.max(
    0,
    matches.findIndex(({ part }) => part >= start),
  )

/** The same search in new content. It stays at its match, and goes nowhere. */
function inNewContent({ view: last, query, ...search }: Search, view: DocumentView): Search {
  const matches = find(view, query)
  const start = samePart(last, view, search.start) ?? search.start
  const match = search.matches[search.current]
  const part = match && samePart(last, view, match.part)
  // The same one of all that are in its part.
  const before = search.matches.slice(0, search.current).filter(({ part }) => part === match?.part).length
  const here = matches.filter((match) => match.part === part)
  const current = here.length
    ? matches.indexOf(here[Math.min(before, here.length - 1)])
    : firstFrom(matches, part ?? start)
  return { view, query, matches, current, start }
}

/** The words that someone looks for in an Office file or an e-book, and where they are. */
export function useDocumentSearch({
  page,
  view,
  at,
  show,
  forget,
}: {
  page: FullView
  view: DocumentView
  /** The part that shows, from 0. */
  at: number
  /** Goes to a match. */
  show: (match: Found) => void
  /** Takes the marks from other words that something led to. */
  forget?: () => void
}) {
  const [last, setSearch] = useState<Search>()
  const search = last && last.view !== view ? inNewContent(last, view) : last
  if (search !== last) setSearch(search)
  const input = useRef<HTMLInputElement>(null)
  function showMatch(search: Search, current: number) {
    const match = search.matches[current]
    setSearch({ ...search, current })
    if (match) show(match)
  }
  function look(query: string, start = search?.start ?? at) {
    const matches = find(view, query)
    const current = firstFrom(matches, start)
    showMatch({ view, query, matches, current, start }, current)
  }
  function step(by: number) {
    const total = search?.matches.length
    if (total) showMatch(search, (search.current + by + total) % total)
  }
  /** Opens the search, or looks for other words. It begins at `part`, if something went there just now. */
  function open(query?: string, part?: number) {
    input.current?.select()
    forget?.()
    if (query) return look(query, part)
    const empty = { view, query: '', matches: [], current: 0, start: part ?? at }
    setSearch((search) => (query === undefined && search) || empty)
  }
  const openIt = useEffectEvent((query?: string) => open(query))
  useEffect(() => {
    page.find = (query) => openIt(query)
  }, [page])
  function end() {
    setSearch(undefined)
    forget?.()
    page.focus()
  }
  return { search, input, look, step, open, end }
}
