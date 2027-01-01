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

const typing = '.ic-editor-container:not(.ic-editor-container--hidden) textarea'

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
  const field = () => root?.querySelector<HTMLTextAreaElement>(typing)
  useImperativeHandle(ref, () => ({
    refresh,
    focus: () => root?.querySelector<HTMLElement>('.ic-workbook-container')?.focus({ preventScroll: true }),
    isEditing: () => !!field(),
    cell: () => root?.querySelector('.ic-worksheet-cell-outline') ?? null,
    selectAt(clientX, clientY) {
      const cells = root?.querySelector('.ic-worksheet-sheet-container')
      const at = { clientX, clientY, pointerType: 'mouse', bubbles: true }
      for (const type of ['pointerdown', 'pointerup']) cells?.dispatchEvent(new PointerEvent(type, at))
    },
    closeDialog: () =>
      root?.querySelector<HTMLElement>('.ic-link-dialog .ic-modal-dialog-header button')?.click(),
    finish: () =>
      field()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })),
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
  function escape(event: ReactKeyboardEvent) {
    const { target } = event
    if (event.key !== 'Escape' || !(target instanceof Element)) return
    const paints = root?.querySelector<HTMLElement>('.ic-worksheet-sheet-container')?.style.cursor
    const ends = copied.current || (paints && paints !== 'auto')
    copied.current = false
    if (ends || !target.matches('.ic-workbook-container')) return
    event.stopPropagation()
    onEscape()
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
      onKeyDownCapture={escape}
      // Whatever it ended, such as typing into a cell, the sheet stays open.
      onKeyDown={(event) => event.key === 'Escape' && event.stopPropagation()}
    >
      {workbook}
    </div>
  )
}
