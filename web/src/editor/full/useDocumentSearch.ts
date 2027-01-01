import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { DocumentView } from '../../api'
import type { FullView } from '../parts/fullView'
import { findInSheets, findInTexts, textsOf, type Found } from './documentWords'

export interface Search {
  query: string
  matches: Found[]
  current: number
  /** The part that was there when the search began. */
  start: number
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
  const [search, setSearch] = useState<Search>()
  const input = useRef<HTMLInputElement>(null)
  function showMatch(search: Search, current: number) {
    const match = search.matches[current]
    setSearch({ ...search, current })
    if (match) show(match)
  }
  function look(query: string, start = search?.start ?? at) {
    const matches = view.format === 'xlsx' ? findInSheets(view, query) : findInTexts(textsOf(view), query)
    // The first one from there on.
    const current = Math.max(
      0,
      matches.findIndex(({ part }) => part >= start),
    )
    showMatch({ query, matches, current, start }, current)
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
    const empty = { query: '', matches: [], current: 0, start: part ?? at }
    setSearch((search) => (query === undefined && search) || empty)
  }
  const find = useEffectEvent((query?: string) => open(query))
  useEffect(() => {
    page.find = (query) => find(query)
  }, [page])
  function end() {
    setSearch(undefined)
    forget?.()
    page.focus()
  }
  return { search, input, look, step, open, end }
}
