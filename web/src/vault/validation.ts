import type { Entry } from '../api'
import { oneForm } from '../lib/text'
import { basename } from './paths'

// The same rules as internal/vault/paths.go. The server checks them again;
// here they stop a change before it is stored for sync. Two rules are only here:
// nobody gets a name with a blank at its start or end, which is hard to see, or one
// that looks the same as another, because only the form of an accent is different.

/** The size of the largest note, and of the largest text file that Folio reads. */
export const largestText = 4 * 1024 ** 2

/** What a field says about a name. Some of them look at it before `validatePath` does. */
export const nameProblems = {
  empty: 'Enter a name.',
  slash: 'Enter a name without slashes.',
  colon: 'Enter a name without colons or backslashes.',
  dot: 'Enter a name that does not start with a dot.',
  blank: 'Enter a name without spaces at its start or end.',
  long: 'This name is too long. Choose a shorter one.',
  characters: 'This name has characters that a file name cannot have.',
  taken: 'This name is already taken. Choose a different name.',
  inside: 'Cannot move a folder into itself.',
}

const blankEnd = /^\s|\s(?:\.md)?$/i
export const bytes = (text: string) => new Blob([text]).size

export function validateText(text: string) {
  if (text.includes('\0') || /[\ud800-\udfff]/u.test(text)) throw new Error('The note contains invalid text.')
  if (bytes(text) > largestText)
    throw new Error('Note exceeds 4 MiB. Export a copy or shorten the note before syncing.')
}

export function validatePath(entries: Entry[], path: string, kind: Entry['kind'], id?: string) {
  const parts = path.split('/')
  // A name from outside Folio can have such blanks. Its folder takes new files
  // all the same, and the file keeps its name when it only moves.
  const there = (name: string, i: number) => {
    const folder = parts.slice(0, i + 1).join('/')
    return entries.some(
      (e) =>
        !e.deleted &&
        (e.path === folder || (e.id === id && i === parts.length - 1 && basename(e.path) === name)),
    )
  }
  if (parts.some((p) => !p)) throw new Error(nameProblems.empty)
  if (/[:\\]/.test(path)) throw new Error(nameProblems.colon)
  if (/[\p{Cc}\ud800-\udfff]|%2f|%5c/iu.test(path)) throw new Error(nameProblems.characters)
  if (parts.some((p) => /^(?:\.|%2e)/i.test(p))) throw new Error(nameProblems.dot)
  if (parts.some((p, i) => blankEnd.test(p) && !there(p, i))) throw new Error(nameProblems.blank)
  if (parts.some((p) => bytes(p) > 255) || bytes(path) > 4095) throw new Error(nameProblems.long)
  if (kind !== 'folder' && /\.md$/i.test(path) !== (kind === 'note'))
    throw new Error('Only notes can have a .md extension.')
  const form = oneForm(path)
  for (const entry of entries) {
    if (entry.deleted) continue
    if (entry.id !== id && oneForm(entry.path) === form) throw new Error(nameProblems.taken)
    if (!path.startsWith(entry.path + '/')) continue
    if (entry.id === id) throw new Error(nameProblems.inside)
    if (entry.kind !== 'folder') throw new Error(`${entry.path} is not a folder.`)
  }
}
