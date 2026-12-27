export type Arrow = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'

/**
 * Where an arrow key leads from an item. The items are in groups with rows of their own, so
 * the last row of a group can be short.
 */
export function step(from: number, arrow: Arrow, counts: number[], columns: number) {
  const groups = counts.filter(Boolean)
  const last = groups.reduce((sum, count) => sum + count, 0) - 1
  if (arrow === 'ArrowLeft') return Math.max(0, from - 1)
  if (arrow === 'ArrowRight') return Math.min(last, from + 1)
  let start = 0
  let at = 0
  while (from >= start + groups[at]) start += groups[at++]
  const offset = from - start
  const column = offset % columns
  const rowOf = (index: number) => Math.floor(index / columns)
  const end = groups[at] - 1
  if (arrow === 'ArrowDown') {
    if (rowOf(offset) < rowOf(end)) return start + Math.min(offset + columns, end)
    return at + 1 < groups.length ? start + end + 1 + Math.min(column, groups[at + 1] - 1) : last
  }
  if (offset >= columns) return from - columns
  if (!at) return 0
  const above = groups[at - 1] - 1
  return start - groups[at - 1] + Math.min(rowOf(above) * columns + column, above)
}
