/**
 * Returns the DOM caret node and offset at viewport coordinates, falling back
 * to `caretRangeFromPoint` for browsers without `caretPositionFromPoint` (Safari < 26).
 */
export function caretPointFromCoords(x: number, y: number): { node: Node; offset: number } | undefined {
  const point = document.caretPositionFromPoint?.(x, y)
  if (point) return { node: point.offsetNode, offset: point.offset }
  const range = document.caretRangeFromPoint?.(x, y)
  if (range) return { node: range.startContainer, offset: range.startOffset }
  return undefined
}
