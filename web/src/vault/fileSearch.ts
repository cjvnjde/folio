import type { Entry } from '../api'
import { byName } from './noteFolders'
import { folded } from '../lib/text'
import { label, splitTitle } from './titles'

/**
 * The files with every typed word in their name or folder. A name that starts with what
 * was typed is the closest, and a note is closer than another file.
 */
export function matchFiles(files: Entry[], typed: string) {
  const query = folded(typed.trim())
  const words = query.split(/\s+/)
  return files
    .filter(({ path }) => words.every((word) => folded(path).includes(word)))
    .map((entry) => {
      const { title } = splitTitle(label(entry))
      const at = ` ${folded(title)}`.indexOf(` ${query}`)
      const distance = at === 0 ? 0 : at > 0 ? 1 : folded(title).includes(query) ? 2 : 3
      return { entry, title, distance: 2 * distance + Number(entry.kind !== 'note') }
    })
    .sort((a, b) => a.distance - b.distance || byName(a.title, b.title))
    .map(({ entry }) => entry)
}
