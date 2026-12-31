import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { EditorView } from '@codemirror/view'
import { useExit } from '../../ui/useExit'

/** The list that is open above the prompt. */
export interface Picker {
  kind: 'commands' | 'files' | 'models' | 'effort'
  query: string
  /** What a file or passage from the list replaces in the prompt. */
  from: number
  to: number
  /**
   * Where the query is typed: in the list itself, after a "/" in the prompt's
   * field, which holds the query meanwhile, or after an "@" in the prompt.
   */
  source: 'menu' | 'slash' | 'mention'
}

export function usePromptPicker(view: RefObject<EditorView | null>, focused: boolean) {
  const [picker, setPicker] = useState<Picker | null>(null)
  const [cursor, setCursor] = useState(0)
  const { shown, ref, inert } = useExit(picker)
  const list = useRef<HTMLDivElement>(null)
  const listId = useId()
  // Only a typed slash temporarily borrows the prompt field. Button
  // menus keep both the draft and its insertion point in CodeMirror.
  const searching = picker?.source === 'slash' ? picker : null

  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0
  }, [shown?.kind, shown?.query])
  useLayoutEffect(() => {
    if (!focused) setPicker(null)
  }, [focused])

  function show(next: Picker) {
    setPicker(next)
    setCursor(0)
  }
  function close() {
    setPicker(null)
  }
  function open(kind: Picker['kind'], query?: string) {
    const { from, to } = (picker?.source === 'mention' ? null : picker) ?? view.current!.state.selection.main
    const source = query === undefined && !searching ? 'menu' : 'slash'
    show({ kind, query: query ?? '', from, to, source })
    view.current!.focus()
  }
  function finish() {
    close()
    view.current!.focus()
  }
  const active = (count: number) => (cursor < count ? cursor : 0)
  function move(step: 1 | -1, count: number) {
    if (!count) return
    const next = (active(count) + step + count) % count
    setCursor(next)
    list.current?.children[next]?.scrollIntoView({ block: 'nearest' })
  }
  return {
    picker,
    /** The same list, also while it fades out after it was closed. */
    shown,
    /** The list whose query is typed in the prompt's field. */
    searching,
    popup: { ref, inert },
    list,
    listId,
    show,
    /** Opens a list. With a query, even an empty one, it is typed in the prompt's field. */
    open,
    close,
    /** Closes the list and goes on with the prompt. */
    finish,
    /** Which one of so many choices is marked. */
    active,
    mark: setCursor,
    move,
  }
}

export type PromptPickerState = ReturnType<typeof usePromptPicker>
