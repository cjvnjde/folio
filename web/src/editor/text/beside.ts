import type { ChangeDesc } from '@codemirror/state'
import type { BufferText } from './buffer'

const isBreak = (char?: string) => char === '\n' || char === '\r'
const opensLine = (text: string, at: number) => at === 0 || isBreak(text[at - 1])
const endsLine = (text: string, at: number) => at === text.length || isBreak(text[at])

function breaksBefore(text: string, at: number) {
  let count = 0
  for (; at > 0 && isBreak(text[at - 1]); count++) at -= text.slice(at - 2, at) === '\r\n' ? 2 : 1
  return count
}

/**
 * Where new lines for an older text go in the one that is there now, when somebody else put something
 * at the same place meanwhile: after that, with as much space before them as they had. Two answers can
 * both write at the end of a note. Gives nothing for a part of a line, which could be the same
 * correction twice, and for lines that are there already. The server does the same, see Beside in
 * internal/merge.
 */
export function beside(base: BufferText, current: BufferText, at: number, text: string, changes: ChangeDesc) {
  const lines = text.replace(/^[\r\n]+/, '')
  const lead = breaksBefore(text, text.length - lines.length)
  const closed = isBreak(text.at(-1))
  if (!lines.trim() || !(lead || opensLine(base.text, at)) || !(closed || endsLine(base.text, at))) return
  const pos = base.cm(at)
  let gone = false
  changes.iterChangedRanges((from, to) => {
    if (from < pos && to > pos) gone = true
  })
  if (gone) return
  const from = current.raw(changes.mapPos(pos, -1))
  const to = current.raw(changes.mapPos(pos, 1))
  const now = current.text
  if (now.slice(from, to).replace(/\r\n?/g, '\n').includes(lines.trim().replace(/\r\n?/g, '\n'))) return
  // The line of somebody who writes right there stays whole.
  if (!endsLine(now, to) && !(closed && opensLine(now, to))) return
  // The start of a note has no line break, but what comes second there is a paragraph of its own.
  const space = lead + (at ? breaksBefore(base.text, at) : 2)
  const missing = to ? Math.max(0, space - breaksBefore(now, to)) : lead
  return { at: to, text: current.newline.repeat(missing) + lines }
}
