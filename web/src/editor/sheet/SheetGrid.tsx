import {
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'
import { init, IronCalc, type IronCalcHandle } from '@ironcalc/workbook'
import program from '@ironcalc/wasm/wasm_bg.wasm?url'
import '@ironcalc/workbook/style.css'
import { forInputMethod } from '../../ui/inputMethod'
import type { Book } from './book'
import { startEngine } from './engine'
import './sheetGrid.css'

// The spreadsheet itself: cells, formula bar, tools and tabs of IronCalc, in the colors of Folio.

export { Book } from './book'

/** Loads what the grid needs before it can show. */
export async function startGrid() {
  await startEngine()
  // The engine is there already. This gets its words ready.
  await init(program)
}

export interface Grid {
  /** Draws what is in the book now. */
  refresh: () => void
  focus: () => void
  /** Whether someone types into a cell. */
  isEditing: () => boolean
  /** Takes what is being typed into the cell. */
  finish: () => void
  /** The frame around the selected cell. */
  cell: () => Element | null
  /** Selects the cell at a place on the screen. */
  selectAt: (x: number, y: number) => void
  /** Closes the dialog for links that the component has itself. */
  closeDialog: () => void
}

const cellTyping =
  '.ic-worksheet-editor-wrapper .ic-editor-container:not(.ic-editor-container--hidden) textarea'
const anyTyping = '.ic-editor-container:not(.ic-editor-container--hidden) textarea'
const arrows = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])

function press(target: Element, init: KeyboardEventInit) {
  target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
}

export function SheetGrid({
  ref,
  book,
  dark,
  name,
  onReady,
  onEscape,
}: {
  ref: Ref<Grid>
  book: Book
  dark: boolean
  name: string
  /** The cells are there, and can take the focus. */
  onReady: () => void
  /** Escape was pressed while there was nothing else to end. */
  onEscape: () => void
}) {
  // The colors are on the element around it, which has to be there first.
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const grid = useRef<IronCalcHandle>(null)
  const refresh = () => grid.current?.workbook?.refresh()
  const field = () => {
    const active = document.activeElement
    if (active instanceof HTMLTextAreaElement && root?.contains(active) && active.matches(anyTyping))
      return active
    return root?.querySelector<HTMLTextAreaElement>(cellTyping)
  }
  useImperativeHandle(ref, () => ({
    refresh,
    focus: () => root?.querySelector<HTMLElement>('.ic-workbook-container')?.focus({ preventScroll: true }),
    isEditing: () => !!root?.querySelector(cellTyping),
    cell: () => root?.querySelector('.ic-worksheet-cell-outline') ?? null,
    selectAt(clientX, clientY) {
      const cells = root?.querySelector('.ic-worksheet-sheet-container')
      const at = { clientX, clientY, pointerType: 'mouse', bubbles: true }
      for (const type of ['pointerdown', 'pointerup']) cells?.dispatchEvent(new PointerEvent(type, at))
    },
    closeDialog: () =>
      root?.querySelector<HTMLElement>('.ic-link-dialog .ic-modal-dialog-header button')?.click(),
    finish: () => {
      const target = field()
      if (target) press(target, { key: 'Enter' })
    },
  }))
  // It reads the colors only when it draws.
  useLayoutEffect(refresh, [dark])
  // It forgets its zoom and its open panel whenever it is rendered again.
  const workbook = useMemo(
    () => root && <IronCalc ref={grid} model={book.live} rootContainer={root} />,
    [book, root],
  )
  const ready = useEffectEvent(onReady)
  useEffect(() => {
    if (workbook) ready()
  }, [workbook])
  // It only knows when the window changes its size, not when the chat or the sidebar takes some of it.
  useEffect(() => {
    if (!root) return
    const resized = new ResizeObserver(() => flushSync(refresh))
    resized.observe(root)
    return () => resized.disconnect()
  }, [root])
  // The component takes every Escape. The first one after a copy ends the line around the cells.
  const copied = useRef(false)
  // Whether arrow keys move the caret inside the cell rather than picking formula references.
  const editMode = useRef(false)
  function keyDown(event: ReactKeyboardEvent) {
    const { target, key, shiftKey, ctrlKey, metaKey, altKey } = event
    if (forInputMethod(event) || !(target instanceof Element)) return
    const bare = !shiftKey && !ctrlKey && !metaKey && !altKey
    if (target.matches('.ic-workbook-container')) {
      if (key === 'Escape') {
        const paints = root?.querySelector<HTMLElement>('.ic-worksheet-sheet-container')?.style.cursor
        const ends = copied.current || (paints && paints !== 'auto')
        copied.current = false
        if (ends) return
        event.stopPropagation()
        onEscape()
      } else if (key === 'Enter' && !ctrlKey && !metaKey && !altKey) {
        // As in Google Sheets, Enter opens the selected cell for editing.
        editMode.current = true
        event.preventDefault()
        event.stopPropagation()
        press(target, { key: 'F2' })
      } else if (key === 'Backspace' && bare) {
        // On Mac the Delete key sends Backspace; clear the whole selection rather than opening one cell.
        event.preventDefault()
        event.stopPropagation()
        press(target, { key: 'Delete' })
      } else if (key === 'F2' && bare) {
        editMode.current = true
      } else if (key.length === 1 && !ctrlKey && !metaKey && !altKey) {
        editMode.current = false
      }
      return
    }
    if (!(target instanceof HTMLTextAreaElement) || !target.matches(anyTyping)) return
    if (key === 'F2' && bare) {
      editMode.current = !editMode.current
      event.preventDefault()
      event.stopPropagation()
    } else if (key === 'Home' || key === 'End') {
      editMode.current = true
    } else if (key === 'Enter' && (metaKey || (ctrlKey && !shiftKey)) && !altKey) {
      // A new line in the cell, matching Google Sheets alongside Alt+Enter.
      event.preventDefault()
      event.stopPropagation()
      press(target, { key: 'Enter', altKey: true })
    } else if (arrows.has(key)) {
      if ((key === 'ArrowUp' || key === 'ArrowDown') && bare && document.querySelector('.ic-fh-list')) return
      if (editMode.current || !target.value.startsWith('=') || altKey || ctrlKey || metaKey)
        event.stopPropagation()
    }
  }
  return (
    <div
      ref={setRoot}
      className="sheet-grid"
      role="group"
      aria-label={name}
      onCopy={() => (copied.current = true)}
      onCut={() => (copied.current = true)}
      onPaste={() => (copied.current = false)}
      onDoubleClickCapture={(event) => {
        if (event.target instanceof Element && event.target.closest('.ic-worksheet-sheet-container'))
          editMode.current = true
      }}
      onPointerDownCapture={(event) => {
        if (event.target instanceof Element && event.target.matches(anyTyping)) editMode.current = true
      }}
      onKeyDownCapture={keyDown}
      // Whatever it ended, such as typing into a cell, the sheet stays open.
      onKeyDown={(event) => event.key === 'Escape' && event.stopPropagation()}
    >
      {workbook}
    </div>
  )
}
