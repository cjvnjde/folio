import type { Entry } from '../api'
import { byName, folded } from '../lib/text'
import { label, splitTitle } from './titles'

/**
 * How far a title is from what was typed: 0 when it starts with that, 1 when one of its words
 * does, 2 when it is inside of a word, and 3 when the title doesn't have it.
 */
export function distance(title: string, typed: string) {
  const query = folded(typed.trim())
  const at = ` ${folded(title)}`.indexOf(` ${query}`)
  return at === 0 ? 0 : at > 0 ? 1 : folded(title).includes(query) ? 2 : 3
}

const kinds: Entry['kind'][] = ['note', 'asset', 'folder']

/**
 * The files with every typed word in their name or folder. A name that starts with what
 * was typed is the closest. A note is closer than another file, and that is closer than a folder.
 */
export function matchFiles(files: Entry[], typed: string) {
  const query = folded(typed.trim())
  const words = query.split(/\s+/)
  return files
    .filter(({ path }) => words.every((word) => folded(path).includes(word)))
    .map((entry) => {
      const { title } = splitTitle(label(entry))
      return { entry, title, away: 3 * distance(title, query) + kinds.indexOf(entry.kind) }
    })
    .sort((a, b) => a.away - b.away || byName(a.title, b.title))
    .map(({ entry }) => entry)
}
