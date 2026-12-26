/** A stretch of a text. */
export interface Span {
  from: number
  to: number
}

/** A place in a text, and what to write there instead. */
export interface Change extends Span {
  insert: string
}

export const inOrder = (a: Change, b: Change) => a.from - b.from || a.to - b.to

export function applyChanges(text: string, changes: readonly Change[]) {
  let result = '',
    at = 0
  for (const { from, to, insert } of [...changes].sort(inOrder)) {
    result += text.slice(at, from) + insert
    at = to
  }
  return result + text.slice(at)
}
