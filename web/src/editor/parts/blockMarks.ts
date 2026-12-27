import { startOf } from '../../lib/text'
import { linkTarget } from '../../vault/links'
import type { Span } from '../text/textChanges'

/**
 * What tells a block from the others of its note, also after the note was changed where nobody
 * could follow it: the name of the file that it shows, or else what it starts with, and how many
 * blocks above it have the same.
 */
export interface Mark {
  file?: string
  start?: string
  nth: number
}

const embed = /!\[\[([^[\]\n]+)\]\]|!\[[^\]\n]*\]\(\s*(<[^>\n]*>|[^)\s]*)[^)\n]*\)/g
// Long enough to tell two tables or diagrams apart, and short enough for a picture that is all
// in its address.
const START = 200

// The name stays when the file or the note moves to another folder.
function nameOf(target: string) {
  const name = target.slice(target.lastIndexOf('/') + 1) || target
  try {
    return startOf(decodeURIComponent(name), START)
  } catch {
    return startOf(name, START)
  }
}

/** Marks the blocks of a text, and finds a block by its mark. */
export function blockMarks(text: string) {
  let found: (Span & { file: string })[] | undefined
  const embeds = () =>
    (found ??= Array.from(text.matchAll(embed), ({ 0: whole, 1: wiki, 2: url = '', index }) => ({
      from: index,
      to: index + whole.length,
      file: nameOf(linkTarget(wiki ?? url, wiki !== undefined)),
    })))
  function* starting(start: string) {
    for (let from = text.indexOf(start); from >= 0; from = text.indexOf(start, from + start.length))
      yield { from, to: from + start.length }
  }
  const all = ({ file, start }: Omit<Mark, 'nth'>): Span[] =>
    file !== undefined ? embeds().filter((one) => one.file === file) : start ? [...starting(start)] : []
  return {
    at({ from, to }: Span): Mark {
      const file = embeds().find((one) => one.from === from)?.file
      const own = file === undefined ? { start: startOf(text.slice(from, to), START) } : { file }
      return { ...own, nth: all(own).filter((one) => one.from < from).length }
    },
    /** With fewer of them than before, it is the last one. */
    find(mark: Mark): Span | undefined {
      const same = all(mark)
      return same[Math.min(mark.nth, same.length - 1)]
    },
  }
}
