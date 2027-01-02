import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { loadPart } from '../../lib/lazyPart'
import { forInputMethod } from '../../ui/inputMethod'
import { Book } from './book'
import { drawTab, type DrawnTab } from './drawSheet'
import { startEngine } from './engine'
import { linkedFile, sheetsBeside, tabInFormula, type Resolve } from './places'
import { cellName } from './range'
import type { DrawLink } from './sheet'

// Live embedded sheet inside a note: always shows a scrollable grid of cells (including empty
// cells) inside a fixed, manually resizable frame. Clicking selects a cell without shifting the
// layout; typing, Enter or double-clicking edits directly in place.

const initial = { rows: 20, columns: 10 }
const limits = { rows: 200, columns: 60 }
const buffer = { rows: 6, columns: 4 }
const scrollEdge = 48

export interface InlineOptions {
  host: HTMLElement
  body: HTMLElement
  entry: Pick<Entry, 'id' | 'path'>
  signal: AbortSignal
  entries: () => Entry[]
  find?: Resolve
  read: (entry: Entry) => Promise<string>
  save: (text: string) => Promise<void>
  onError?: (message: string) => void
  link?: DrawLink
  /** The tab that is currently shown in the note. */
  getTab: () => string
  setTab: (name: string) => void
}

export interface InlineController {
  /** Loads the sheet text into the live grid and draws it. */
  load: (text: string) => Promise<void>
  /** Applies an external version of the file if it differs from what we already have. */
  sync: (text: string) => Promise<void>
  /** Currently selected place (e.g. `Costs!B2`), if a cell is selected. */
  place: () => string | undefined
  /** Commits any open cell edit and waits for pending saves. */
  flush: () => Promise<void>
  /** Releases the underlying workbook. */
  dispose: () => void
}

export function createInlineSheet(options: InlineOptions): InlineController {
  const { host, body, entry, signal, entries, find, read, save, onError, link, getTab, setTab } = options

  let book: Book | undefined
  let selected: { row: number; column: number } | undefined
  let editing: { row: number; column: number; value: string; swallow?: string } | undefined
  let minRows = initial.rows
  let minColumns = initial.columns
  let lastSaved = ''
  let saveChain = Promise.resolve()
  let scroller: HTMLDivElement | undefined

  const report = (error: unknown) => onError?.(errorMessage(error))

  function sheetIndex() {
    if (!book) return 0
    const tabs = book.tabs
    const idx = tabs.findIndex(({ name, state }) => state === 'visible' && name === getTab())
    if (idx >= 0) return idx
    return Math.max(
      0,
      tabs.findIndex(({ state }) => state === 'visible'),
    )
  }

  function queueSave() {
    if (!book) return
    const next = book.text()
    if (next === lastSaved) return
    lastSaved = next
    saveChain = saveChain
      .then(() => save(next))
      .catch((error: unknown) => {
        if (!signal.aborted) report(error)
      })
  }

  async function refreshImports(opened: Book) {
    const names = opened.files()
    if (!names.size) return
    const { importsOf } = await loadPart(import('./otherSheets'))
    const all = entries()
    const files = await importsOf(names, sheetsBeside(entry.path, all, find), all, read, [entry.id])
    if (!signal.aborted) opened.setImported(files)
  }

  function drawLink(target: string, words: string) {
    const other = linkedFile(target)
    const el = target.startsWith('#') ? undefined : link?.(other ?? target, other !== undefined)
    el?.append(words)
    return el ?? words
  }

  function cellEl(row: number, column: number) {
    return scroller?.querySelector<HTMLTableCellElement>(`td[data-cell="${row}:${column}"]`) ?? null
  }

  function focusCell() {
    if (!selected) return
    cellEl(selected.row, selected.column)?.focus({ preventScroll: true })
  }

  function growFor(row: number, column: number) {
    const wantRows = Math.min(limits.rows, Math.max(minRows, row + buffer.rows))
    const wantCols = Math.min(limits.columns, Math.max(minColumns, column + buffer.columns))
    if (wantRows !== minRows || wantCols !== minColumns) {
      minRows = wantRows
      minColumns = wantCols
      return true
    }
    return false
  }

  function syncSelection() {
    if (!scroller) return
    for (const prev of scroller.querySelectorAll<HTMLTableCellElement>('td.is-selected')) {
      prev.classList.remove('is-selected')
      prev.tabIndex = -1
    }
    if (selected) {
      const td = cellEl(selected.row, selected.column)
      if (td) {
        td.classList.add('is-selected')
        td.tabIndex = 0
      }
    }
  }

  function moveBy(dr: number, dc: number) {
    if (!book || !selected) return
    const sheet = sheetIndex()
    let row = Math.max(1, Math.min(limits.rows, selected.row + dr))
    let col = Math.max(1, Math.min(limits.columns, selected.column + dc))
    while (dr && row > 1 && row < limits.rows && !Math.round(book.live.getRowHeight(sheet, row))) row += dr
    while (dc && col > 1 && col < limits.columns && !Math.round(book.live.getColumnWidth(sheet, col)))
      col += dc
    selected = { row, column: col }
    book.live.setSelectedSheet(sheet)
    book.select(row, col)
    if (growFor(row, col)) render()
    else syncSelection()
    cellEl(row, col)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    focusCell()
  }

  function commitOpenEdit() {
    if (!book || !editing) return false
    const { row, column, value } = editing
    const sheet = sheetIndex()
    editing = undefined
    if (value !== book.live.getCellContent(sheet, row, column)) {
      book.live.setUserInput(sheet, row, column, value)
      book.live.evaluate()
    }
    return true
  }

  function commitEdit(moveDr = 0, moveDc = 0) {
    if (!editing) return
    const { row, column } = editing
    commitOpenEdit()
    selected = { row, column }
    if (moveDr || moveDc) {
      moveBy(moveDr, moveDc)
      render()
      focusCell()
    } else {
      render()
      focusCell()
    }
  }

  function cancelEdit() {
    if (!editing) return
    editing = undefined
    render()
    focusCell()
  }

  function clearSelection() {
    const hadEdit = commitOpenEdit()
    if (!selected && !hadEdit) return
    selected = undefined
    if (hadEdit) render()
    else syncSelection()
  }

  function startEdit(row: number, column: number, initialValue?: string, swallow?: string) {
    if (!book) return
    const sheet = sheetIndex()
    selected = { row, column }
    const raw = initialValue !== undefined ? initialValue : book.live.getCellContent(sheet, row, column)
    editing = { row, column, value: raw, swallow }
    growFor(row, column)
    render()
    const input = scroller?.querySelector<HTMLTextAreaElement>('textarea.drawn-sheet-input')
    if (input) {
      input.focus({ preventScroll: true })
      input.setSelectionRange(input.value.length, input.value.length)
    }
  }

  function handleCellKeyDown(event: KeyboardEvent, row: number, column: number) {
    if (forInputMethod(event) || !book) return
    const { key, shiftKey, ctrlKey, metaKey, altKey } = event
    const mod = metaKey || ctrlKey
    const bare = !shiftKey && !ctrlKey && !metaKey && !altKey

    if (mod && !altKey && key.toLowerCase() === 'z') {
      event.preventDefault()
      event.stopPropagation()
      if (shiftKey) book.redo()
      else book.undo()
      book.live.evaluate()
      render()
      focusCell()
      return
    }
    if (mod && !altKey && !shiftKey && key.toLowerCase() === 'y') {
      event.preventDefault()
      event.stopPropagation()
      book.redo()
      book.live.evaluate()
      render()
      focusCell()
      return
    }

    if (key === 'ArrowRight' && bare) {
      event.preventDefault()
      event.stopPropagation()
      moveBy(0, 1)
    } else if (key === 'ArrowLeft' && bare) {
      event.preventDefault()
      event.stopPropagation()
      moveBy(0, -1)
    } else if (key === 'ArrowDown' && bare) {
      event.preventDefault()
      event.stopPropagation()
      moveBy(1, 0)
    } else if (key === 'ArrowUp' && bare) {
      event.preventDefault()
      event.stopPropagation()
      moveBy(-1, 0)
    } else if (key === 'Tab' && !ctrlKey && !metaKey && !altKey) {
      event.preventDefault()
      event.stopPropagation()
      moveBy(0, shiftKey ? -1 : 1)
    } else if ((key === 'Enter' && !ctrlKey && !metaKey && !altKey) || (key === 'F2' && bare)) {
      event.preventDefault()
      event.stopPropagation()
      startEdit(row, column, undefined, key === 'Enter' ? '\n' : undefined)
    } else if ((key === 'Backspace' || key === 'Delete') && bare) {
      event.preventDefault()
      event.stopPropagation()
      const sheet = sheetIndex()
      if (book.live.getCellContent(sheet, row, column) !== '') {
        book.live.setUserInput(sheet, row, column, '')
        book.live.evaluate()
        render()
        focusCell()
      }
    } else if (key === 'Escape' && bare) {
      event.preventDefault()
      event.stopPropagation()
      clearSelection()
    } else if (key.length === 1 && !ctrlKey && !metaKey && !altKey) {
      event.preventDefault()
      event.stopPropagation()
      startEdit(row, column, key, key)
    }
  }

  function handleInputKeyDown(event: KeyboardEvent, input: HTMLTextAreaElement) {
    if (forInputMethod(event)) return
    if (editing) editing.swallow = undefined
    const { key, shiftKey, ctrlKey, metaKey, altKey } = event
    event.stopPropagation()
    if (key === 'Enter') {
      if (altKey || metaKey || (ctrlKey && !shiftKey)) {
        event.preventDefault()
        const start = input.selectionStart
        const end = input.selectionEnd
        input.setRangeText('\n', start, end, 'end')
        if (editing) editing.value = input.value
        return
      }
      event.preventDefault()
      commitEdit(shiftKey ? -1 : 1, 0)
    } else if (key === 'Tab') {
      event.preventDefault()
      commitEdit(0, shiftKey ? -1 : 1)
    } else if (key === 'Escape') {
      event.preventDefault()
      cancelEdit()
    }
  }

  function handleScroll() {
    if (!scroller) return
    const nearBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - scrollEdge
    const nearRight = scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - scrollEdge
    let grew = false
    if (nearBottom && scroller.scrollHeight > scroller.clientHeight && minRows < limits.rows) {
      minRows = Math.min(limits.rows, minRows + buffer.rows)
      grew = true
    }
    if (nearRight && scroller.scrollWidth > scroller.clientWidth && minColumns < limits.columns) {
      minColumns = Math.min(limits.columns, minColumns + buffer.columns)
      grew = true
    }
    if (grew) render()
  }

  function wireTable(tab: DrawnTab) {
    const { table } = tab
    for (const td of table.querySelectorAll<HTMLTableCellElement>('td[data-cell]')) {
      const [row, column] = td.dataset.cell!.split(':').map(Number)
      const isSelected = selected?.row === row && selected?.column === column
      const isEditing = editing?.row === row && editing?.column === column
      td.tabIndex = isSelected && !isEditing ? 0 : -1
      if (isSelected && !isEditing) td.classList.add('is-selected')

      if (isEditing) {
        td.classList.add('is-editing')
        const input = document.createElement('textarea')
        input.className = 'drawn-sheet-input'
        input.rows = 1
        input.value = editing!.value
        input.setAttribute('aria-label', `Cell ${cellName(row, column)}`)
        input.onbeforeinput = (event) => {
          const dup = editing?.swallow
          if (!dup) return
          const same = dup === '\n' ? event.inputType === 'insertLineBreak' : event.data === dup
          editing!.swallow = undefined
          if (same) event.preventDefault()
        }
        input.oninput = () => {
          if (editing) editing.value = input.value
        }
        input.onkeydown = (event) => handleInputKeyDown(event, input)
        input.onmousedown = (event) => event.stopPropagation()
        input.onblur = () => {
          if (editing && editing.row === row && editing.column === column) {
            commitOpenEdit()
            render()
          }
        }
        td.replaceChildren(input)
      } else {
        td.onmousedown = (event) => {
          if ((event.target as Element).closest('a, button')) return
          event.stopPropagation()
        }
        td.onclick = (event) => {
          if ((event.target as Element).closest('a, button')) return
          if (getSelection()?.isCollapsed === false) return
          event.preventDefault()
          event.stopPropagation()
          const hadEdit = commitOpenEdit()
          selected = { row, column }
          book?.live.setSelectedSheet(sheetIndex())
          book?.select(row, column)
          if (hadEdit || growFor(row, column)) render()
          else syncSelection()
          focusCell()
        }
        td.ondblclick = (event) => {
          if ((event.target as Element).closest('a, button')) return
          event.preventDefault()
          event.stopPropagation()
          startEdit(row, column)
        }
        td.onkeydown = (event) => handleCellKeyDown(event, row, column)
      }
    }
  }

  function render() {
    if (!book) return
    const prevLeft = scroller?.scrollLeft ?? 0
    const prevTop = scroller?.scrollTop ?? 0
    const sheet = sheetIndex()
    const visibleTabs = book.tabs.filter(({ state }) => state === 'visible')
    const tabInfo = book.tabs[sheet]
    if (tabInfo) setTab(tabInfo.name)

    const drawn = drawTab(book.live, sheet, {
      rows: limits.rows,
      columns: limits.columns,
      minRows,
      minColumns,
      link: drawLink,
    })
    minRows = Math.max(minRows, drawn.rows + buffer.rows)
    minColumns = Math.max(minColumns, drawn.columns + buffer.columns)
    const tab: DrawnTab = { name: tabInfo?.name ?? '', ...drawn }
    wireTable(tab)

    const nextScroller = document.createElement('div')
    nextScroller.className = 'drawn-sheet-window'
    nextScroller.append(tab.table)
    nextScroller.onscroll = handleScroll
    scroller = nextScroller

    const children: HTMLElement[] = [nextScroller]
    if (visibleTabs.length >= 2) {
      const bar = document.createElement('div')
      bar.className = 'drawn-tabs'
      bar.role = 'tablist'
      for (const one of visibleTabs) {
        const button = document.createElement('button')
        button.type = 'button'
        button.role = 'tab'
        button.textContent = one.name
        button.ariaSelected = String(one.name === tab.name)
        button.onmousedown = (event) => {
          event.preventDefault()
          event.stopPropagation()
        }
        button.onclick = (event) => {
          event.stopPropagation()
          commitOpenEdit()
          setTab(one.name)
          minRows = initial.rows
          minColumns = initial.columns
          selected = undefined
          render()
        }
        bar.append(button)
      }
      children.push(bar)
    }

    body.replaceChildren(...children)
    nextScroller.scrollLeft = prevLeft
    nextScroller.scrollTop = prevTop
  }

  const onOutsidePointer = (event: PointerEvent) => {
    if (!selected && !editing) return
    const target = event.target
    if (target instanceof Node && host.contains(target)) return
    clearSelection()
  }
  document.addEventListener('pointerdown', onOutsidePointer, { capture: true, signal })

  signal.addEventListener('abort', () => {
    book?.free()
    book = undefined
  })

  return {
    async load(text) {
      await startEngine()
      signal.throwIfAborted()
      lastSaved = text
      const opened = new Book(text, {
        changed() {
          queueSave()
        },
        refresh() {
          render()
        },
        isEditing: () => editing !== undefined,
      })
      book?.free()
      book = opened
      await refreshImports(opened)
      if (signal.aborted) return
      opened.live.evaluate()
      render()
    },
    async sync(text) {
      if (!book) return this.load(text)
      if (text !== lastSaved) {
        lastSaved = text
        try {
          book.show(text)
        } catch (error) {
          report(error)
        }
      }
      await refreshImports(book)
      if (!signal.aborted) render()
    },
    place() {
      if (!selected) return undefined
      return `${tabInFormula(getTab())}!${cellName(selected.row, selected.column)}`
    },
    async flush() {
      commitOpenEdit()
      await saveChain
    },
    dispose() {
      book?.free()
      book = undefined
    },
  }
}
