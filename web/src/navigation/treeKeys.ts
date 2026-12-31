import { folded } from '../lib/text'
import { dirname } from '../vault/paths'
import { presentation, type Row } from './tree'

/**
 * The row that an arrow key, Home or End moves to, or 'toggle' when it opens or
 * closes the folder of this one. Undefined for any other key.
 */
export function arrowTarget(key: string, rows: Row[], index: number, expanded: Set<string>) {
  const { entry, level } = rows[index]
  const open = expanded.has(entry.id)
  switch (key) {
    case 'ArrowUp':
      return index - 1
    case 'ArrowDown':
      return index + 1
    case 'Home':
      return 0
    case 'End':
      return rows.length - 1
    case 'ArrowLeft':
      return open ? 'toggle' : rows.findIndex((row) => row.entry.path === dirname(entry.path))
    case 'ArrowRight':
      if (entry.kind === 'folder' && !open) return 'toggle'
      return rows[index + 1]?.level > level ? index + 1 : index
  }
}

/**
 * The next row, around the end, with a title that starts like the text. One letter goes on
 * to another row. With more of them, the row that the first ones found can still be right.
 */
export function findTitle(rows: Row[], index: number, text: string) {
  const start = folded(text)
  for (let step = text.length > 1 ? 0 : 1; step <= rows.length; step++) {
    const next = (index + step) % rows.length
    if (folded(presentation(rows[next].entry).title).startsWith(start)) return next
  }
  return index
}
