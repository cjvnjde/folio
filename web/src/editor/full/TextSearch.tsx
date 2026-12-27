import { useState, type RefObject } from 'react'
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  replaceAll,
  replaceNext,
  searchPanelOpen,
} from '@codemirror/search'
import type { EditorState } from '@codemirror/state'
import type { EditorView, Panel } from '@codemirror/view'
import { useFind } from '../parts/FindPanel'
import { FileSearch } from '../parts/FullTools'
import { ShelfButton } from '../parts/ToolButtons'

/** In place of the panel of an editor whose search is in the header. It gives the state to look through. */
export const searchElsewhere =
  (show: (state?: EditorState) => void) =>
  (view: EditorView): Panel => {
    const dom = document.createElement('div')
    dom.className = 'find-elsewhere'
    return {
      dom,
      top: true,
      mount: () => show(view.state),
      update: ({ state }) => show(state),
      destroy: () => show(),
    }
  }

/** Finds and replaces words of a text file. */
export function TextSearch({
  view,
  state,
  input,
}: {
  view: EditorView
  state: EditorState
  input: RefObject<HTMLInputElement | null>
}) {
  const [replaces, setReplaces] = useState(false)
  const { query, total, current, search, replaceWith, press } = useFind(view, state, input)
  // The text gets the focus back.
  const settle = () => searchPanelOpen(view.state) || view.focus()
  return (
    <FileSearch
      label="Find in file"
      input={input}
      query={query.search}
      change={search}
      press={(event) => {
        press(event)
        settle()
      }}
      current={current}
      total={total}
      previous={() => findPrevious(view)}
      next={() => findNext(view)}
      close={() => {
        closeSearchPanel(view)
        settle()
      }}
      shelf={
        replaces && (
          <div className="full-replace">
            <input
              autoFocus
              aria-label="Replace with"
              placeholder="Replace with…"
              value={query.replace}
              onChange={(event) => replaceWith(event.target.value)}
            />
            <button type="button" disabled={!total} onClick={() => replaceNext(view)}>
              Replace
            </button>
            <button type="button" disabled={!total} onClick={() => replaceAll(view)}>
              Replace all
            </button>
          </div>
        )
      }
    >
      <ShelfButton
        name="Toggle replace"
        isOpen={replaces}
        toggle={() => {
          setReplaces(!replaces)
          if (replaces) input.current!.focus()
        }}
      />
    </FileSearch>
  )
}
