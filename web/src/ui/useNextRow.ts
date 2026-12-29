import { useLayoutEffect, useRef, type RefObject } from 'react'
import { useTopDialog } from './dialogs'
import { takeFocus } from './takeFocus'

// A row can still be drawn while it folds away.
const isThere = (row: HTMLElement) => row.isConnected && !row.closest('[inert]')

/**
 * Keeps the focus in a list whose rows can be deleted. Call the result with the ID of a row
 * that is about to go: once it has, the focus is on the next one that stays, or else on the
 * one before.
 */
export function useNextRow(list: RefObject<HTMLElement | null>, row: 'entry' | 'chat') {
  const leaving = useRef<{ row: HTMLElement; next: HTMLElement[] }>(undefined)
  // Nothing behind an open dialog can have the focus.
  const dialog = useTopDialog()
  useLayoutEffect(() => {
    if (!leaving.current || isThere(leaving.current.row) || dialog) return
    const { row, next } = leaving.current
    leaving.current = undefined
    const { activeElement } = document
    if (activeElement === document.body || row.contains(activeElement)) takeFocus(next.find(isThere))
  })
  return (id: string, stays: (id: string) => boolean = (other) => other !== id) => {
    const rows = [...list.current!.querySelectorAll<HTMLElement>(`[data-${row}]`)]
    const index = rows.findIndex((other) => other.dataset[row] === id)
    if (index === -1) return
    const next = [...rows.slice(index), ...rows.slice(0, index).reverse()]
    leaving.current = { row: rows[index], next: next.filter((other) => stays(other.dataset[row]!)) }
  }
}
