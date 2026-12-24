import type { Entry } from '../api'
import { byName } from './noteFolders'
import { label, splitTitle } from './titles'

/**
 * The files with every typed word in their name or folder. A name that starts with what
 * was typed is the closest, and a note is closer than another file.
 */
export function matchFiles(files: Entry[], typed: string) {
  const query = typed.trim().toLowerCase()
  const words = query.split(/\s+/)
  return files
    .filter(({ path }) => words.every((word) => path.toLowerCase().includes(word)))
    .map((entry) => {
      const { title } = splitTitle(label(entry))
      const at = ` ${title.toLowerCase()}`.indexOf(` ${query}`)
      const distance = at === 0 ? 0 : at > 0 ? 1 : title.toLowerCase().includes(query) ? 2 : 3
      return { entry, title, distance: 2 * distance + Number(entry.kind !== 'note') }
    })
    .sort((a, b) => a.distance - b.distance || byName(a.title, b.title))
    .map(({ entry }) => entry)
}
