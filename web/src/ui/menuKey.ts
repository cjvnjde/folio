import type { KeyboardEvent } from 'react'

/** Opens the context menu of a row with the keys for it, and tells whether it did. */
export function menuKey({ key, shiftKey, currentTarget: row }: KeyboardEvent<HTMLElement>) {
  if (key !== 'ContextMenu' && !(key === 'F10' && shiftKey)) return false
  const { left, bottom } = row.getBoundingClientRect()
  const place = { clientX: left + 20, clientY: bottom }
  row.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, ...place }))
  return true
}
