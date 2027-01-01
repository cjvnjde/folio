import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { EditorSelection, type EditorState, type Text } from '@codemirror/state'
import { EditorView, type Panel } from '@codemirror/view'
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceAll,
  replaceNext,
  SearchQuery,
  setSearchQuery,
} from '@codemirror/search'
import { forInputMethod } from '../../ui/inputMethod'
import { panelKeys } from './commandKeys'
import { render, unmount } from './reactWidget'

// Finds the words as they are typed. Otherwise "\n" in a search would mean a line
// break, and a replacement with a backslash would lose it.
export const findQuery = (search: string, replace = '') => new SearchQuery({ search, replace, literal: true })

/** Looks for other words, and selects the first place that has them. What takes their place stays. */
export function findWords(view: EditorView, words: string) {
  const next = findQuery(words, getSearchQuery(view.state).replace)
  const match = next.valid && next.getCursor(view.state).next()
  const effects = [setSearchQuery.of(next)]
  if (match && !match.done) {
    const selection = EditorSelection.single(match.value.from, match.value.to)
    view.dispatch({
      effects: [...effects, EditorView.scrollIntoView(selection.main, { y: 'center' })],
      selection,
      userEvent: 'select.search',
    })
  } else view.dispatch({ effects })
}

export function findMatches(query: SearchQuery, doc: Text) {
  if (!query.valid) return null
  const cursor = query.getCursor(doc)
  const matches: { from: number; to: number }[] = []
  for (let match = cursor.next(); !match.done; match = cursor.next()) matches.push(match.value)
  return matches
}

/** What an editor finds, and how to look for other words. `input` is the field for them. */
export function useFind(view: EditorView, state: EditorState, input: RefObject<HTMLInputElement | null>) {
  const query = getSearchQuery(state)
  const { from, to } = state.selection.main
  const { doc } = state
  const matches = useMemo(() => findMatches(query, doc), [query, doc])
  const total = matches?.length ?? 0
  const current = matches ? matches.findIndex((match) => match.from === from && match.to === to) + 1 : 0

  const replaceWith = (text: string) =>
    view.dispatch({ effects: setSearchQuery.of(findQuery(query.search, text)) })
  function press(event: KeyboardEvent) {
    if (forInputMethod(event)) return
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
      event.preventDefault()
      if (!total) return
      if (event.target === input.current) (event.shiftKey ? findPrevious : findNext)(view)
      else replaceNext(view)
    } else if (panelKeys(view, event.nativeEvent)) event.preventDefault()
  }
  const search = (words: string) => findWords(view, words)
  return { query, matches, total, current, search, replaceWith, press }
}

function Find({ view, state, label }: { view: EditorView; state: EditorState; label: string }) {
  const input = useRef<HTMLInputElement>(null)
  const [expanded, expand] = useState(false)
  const { query, matches, total, current, search, replaceWith, press } = useFind(view, state, input)
  useLayoutEffect(() => {
    input.current!.setAttribute('main-field', 'true')
    input.current!.focus()
    input.current!.select()
  }, [])
  return (
    <div className="folio-find" role="search" aria-label={label} onKeyDown={press}>
      <div className="find-row">
        <Search size={16} />
        <input
          ref={input}
          aria-label={label}
          placeholder={`${label}…`}
          value={query.search}
          onChange={(e) => search(e.target.value)}
        />
        <button
          className="icon"
          title="Toggle replace"
          aria-label="Toggle replace"
          aria-expanded={expanded}
          onClick={() => {
            expand(!expanded)
            if (expanded) input.current!.focus()
          }}
        >
          {expanded ? <ChevronUp /> : <ChevronDown />}
        </button>
        <span className="find-divider" />
        <button
          className="icon"
          title="Close find"
          aria-label="Close find"
          onClick={() => closeSearchPanel(view)}
        >
          <X />
        </button>
      </div>
      {expanded && (
        <div className="find-row">
          <input
            autoFocus
            aria-label="Replace with"
            placeholder="Replace with…"
            value={query.replace}
            onChange={(e) => replaceWith(e.target.value)}
          />
        </div>
      )}
      {(expanded || matches) && (
        <div className="find-actions">
          <button
            className="icon"
            title="Previous match"
            aria-label="Previous match"
            disabled={!total}
            onClick={() => findPrevious(view)}
          >
            <ArrowUp />
          </button>
          <button
            className="icon"
            title="Next match"
            aria-label="Next match"
            disabled={!total}
            onClick={() => findNext(view)}
          >
            <ArrowDown />
          </button>
          <span role="status">{matches && (total ? `${current} / ${total}` : 'No matches')}</span>
          {expanded && (
            <>
              <button disabled={!total} onClick={() => replaceNext(view)}>
                Replace
              </button>
              <button disabled={!total} onClick={() => replaceAll(view)}>
                Replace all
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** The search of an editor. The label says what it looks through, such as “Find in note”. */
export const findPanel =
  (label: string) =>
  (view: EditorView): Panel => {
    const dom = document.createElement('div')
    const draw = () => render(dom, <Find view={view} state={view.state} label={label} />)
    return {
      dom,
      top: true,
      mount: draw,
      update(update) {
        if (
          update.docChanged ||
          update.selectionSet ||
          getSearchQuery(update.startState) !== getSearchQuery(update.state)
        )
          draw()
      },
      destroy: () => unmount(dom),
    }
  }
