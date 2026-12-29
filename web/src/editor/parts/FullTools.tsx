import { ArrowDown, ArrowUp, Minimize2, Search, X } from 'lucide-react'
import { useLayoutEffect, type KeyboardEventHandler, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useFullBar, type FullView } from './fullView'
import { Tool } from './ToolButtons'

/** Tools that belong together. */
export const ToolGroup = ({ children }: { children: ReactNode }) => (
  <div className="full-group">{children}</div>
)

/** The tools of a file at full size. They are in the header, and the way back to its note is the last. */
export function FullTools({
  label,
  page,
  children,
  row,
  shelf,
  search,
}: {
  label: string
  page: FullView
  children?: ReactNode
  /** More tools than a narrow page has room for in the header. There they get a row below it. */
  row?: ReactNode
  /** What a button of them opens. */
  shelf?: ReactNode
  /** Takes the place of all tools. */
  search?: ReactNode
}) {
  const bar = useFullBar(page)
  const { leave } = page
  if (!bar) return null
  return createPortal(
    <div
      role="group"
      aria-label={label}
      className="full-tools"
      // What is open keeps the focus, and with it its keys.
      onMouseDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
      }}
      // A button that has the focus leaves the keys to what is open as well.
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.target instanceof HTMLInputElement) return
        event.stopPropagation()
        if (!page.element.dispatchEvent(new KeyboardEvent('keydown', event.nativeEvent)))
          event.preventDefault()
      }}
    >
      {search || (
        <>
          {row && (
            <div className="full-row">
              <ToolGroup>{row}</ToolGroup>
              {shelf && <div className="full-shelf">{shelf}</div>}
            </div>
          )}
          {children}
        </>
      )}
      {leave && (
        <ToolGroup>
          <Tool name="Back to the note" keys="Esc" icon={<Minimize2 />} act={leave} />
        </ToolGroup>
      )}
    </div>,
    bar,
  )
}

/** Finds words in the file. */
export function FileSearch({
  label,
  input,
  query,
  change,
  press,
  current,
  total,
  previous,
  next,
  close,
  children,
  shelf,
}: {
  label: string
  input: RefObject<HTMLInputElement | null>
  query: string
  change: (query: string) => void
  press: KeyboardEventHandler
  /** Which one of the matches is chosen, from 1. */
  current: number
  total: number
  previous: () => void
  next: () => void
  close: () => void
  children?: ReactNode
  /** What a button of it opens. */
  shelf?: ReactNode
}) {
  useLayoutEffect(() => {
    input.current!.focus()
    input.current!.select()
  }, [input])
  return (
    <div className="full-search" role="search" aria-label={label} onKeyDown={press}>
      <ToolGroup>
        <Search />
        <input
          ref={input}
          aria-label={label}
          placeholder={`${label}…`}
          value={query}
          onChange={(event) => change(event.target.value)}
        />
        <span role="status">{query && (total ? `${current} / ${total}` : 'No matches')}</span>
        <Tool name="Previous match" icon={<ArrowUp />} disabled={!total} act={previous} />
        <Tool name="Next match" icon={<ArrowDown />} disabled={!total} act={next} />
        {children}
        <Tool name="Close find" icon={<X />} act={close} />
      </ToolGroup>
      {shelf && <div className="full-shelf">{shelf}</div>}
    </div>
  )
}
