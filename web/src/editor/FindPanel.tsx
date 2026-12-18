import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { EditorSelection, type EditorState } from '@codemirror/state'
import { EditorView, runScopeHandlers, type Panel } from '@codemirror/view'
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

function Find({ view, state }: { view: EditorView; state: EditorState }) {
  const input = useRef<HTMLInputElement>(null)
  const [expanded, expand] = useState(false)
  const query = getSearchQuery(state)
  const { from, to } = state.selection.main
  const matches = useMemo(() => {
    if (!query.valid) return null
    const cursor = query.getCursor(state)
    let total = 0,
      current = 0
    for (let match = cursor.next(); !match.done; match = cursor.next()) {
      total++
      if (match.value.from === from && match.value.to === to) current = total
    }
    return { current, total }
  }, [state.doc, query.search, from, to])
  useLayoutEffect(() => {
    input.current!.setAttribute('main-field', 'true')
    input.current!.focus()
    input.current!.select()
  }, [])

  function search(search: string) {
    const next = new SearchQuery({ search, replace: query.replace })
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
  return (
    <div
      className="folio-find"
      role="search"
      aria-label="Find in note"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          event.preventDefault()
          if (!matches?.total) return
          if (event.target === input.current) (event.shiftKey ? findPrevious : findNext)(view)
          else replaceNext(view)
        } else if (runScopeHandlers(view, event.nativeEvent, 'search-panel')) event.preventDefault()
      }}
    >
      <div className="find-row">
        <Search size={16} />
        <input
          ref={input}
          aria-label="Find in note"
          placeholder="Find in note…"
          value={query.search}
          onChange={(e) => search(e.target.value)}
        />
        <button
          className="icon"
          title="Toggle replace"
          aria-label="Toggle replace"
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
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
            aria-label="Replace with"
            placeholder="Replace with…"
            value={query.replace}
            onChange={(e) =>
              view.dispatch({
                effects: setSearchQuery.of(
                  new SearchQuery({ search: query.search, replace: e.target.value }),
                ),
              })
            }
          />
        </div>
      )}
      {(expanded || matches) && (
        <div className="find-actions">
          <button
            className="icon"
            title="Previous match"
            aria-label="Previous match"
            disabled={!matches?.total}
            onClick={() => findPrevious(view)}
          >
            <ArrowUp />
          </button>
          <button
            className="icon"
            title="Next match"
            aria-label="Next match"
            disabled={!matches?.total}
            onClick={() => findNext(view)}
          >
            <ArrowDown />
          </button>
          <span role="status">
            {matches && (matches.total ? `${matches.current} / ${matches.total}` : 'No matches')}
          </span>
          {expanded && (
            <>
              <button disabled={!matches?.total} onClick={() => replaceNext(view)}>
                Replace
              </button>
              <button disabled={!matches?.total} onClick={() => replaceAll(view)}>
                Replace all
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

export function findPanel(view: EditorView): Panel {
  const dom = document.createElement('div')
  const root = createRoot(dom)
  const render = () => root.render(<Find view={view} state={view.state} />)
  return {
    dom,
    top: true,
    mount: render,
    update(update) {
      if (
        update.docChanged ||
        update.selectionSet ||
        getSearchQuery(update.startState) !== getSearchQuery(update.state)
      )
        render()
    },
    destroy: () => queueMicrotask(() => root.unmount()),
  }
}
