import type { Entry } from '../api'
import { byName } from './noteFolders'
import { oneForm } from './paths'
import { label, splitTitle } from './titles'

/**
 * The files with every typed word in their name or folder. A name that starts with what
 * was typed is the closest, and a note is closer than another file.
 */
export function matchFiles(files: Entry[], typed: string) {
  const plain = (text: string) => oneForm(text).toLowerCase()
  const query = plain(typed.trim())
  const words = query.split(/\s+/)
  return files
    .filter(({ path }) => words.every((word) => plain(path).includes(word)))
    .map((entry) => {
      const { title } = splitTitle(label(entry))
      const at = ` ${plain(title)}`.indexOf(` ${query}`)
      const distance = at === 0 ? 0 : at > 0 ? 1 : plain(title).includes(query) ? 2 : 3
      return { entry, title, distance: 2 * distance + Number(entry.kind !== 'note') }
    })
    .sort((a, b) => a.distance - b.distance || byName(a.title, b.title))
    .map(({ entry }) => entry)
}
