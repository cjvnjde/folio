import type { Entry } from '../api'
import { label } from './titles'

const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
/** The order of names in a list: "Trip 9" comes before "Trip 10". */
export const byName = compare

/** A folder at the root of the vault whose notes have a purpose of their own. */
function noteFolder(name: string) {
  const start = name.toLowerCase() + '/'
  const has = (path: string) => path.toLowerCase().startsWith(start)
  return {
    has,
    /** Its notes by name, also those in its subfolders. */
    notes: (entries: Entry[]) =>
      entries
        .filter((entry) => entry.kind === 'note' && !entry.deleted && has(entry.path))
        .sort((a, b) => byName(label(a), label(b))),
    /** Where it is, also before there is one. */
    path: (entries: Entry[]) =>
      entries.find(
        ({ kind, deleted, path }) => kind === 'folder' && !deleted && path.toLowerCase() + '/' === start,
      )?.path ?? name,
  }
}

export const templateNotes = noteFolder('Templates')
export const promptNotes = noteFolder('Prompts')

/**
 * Whether the {{blanks}} and dates in a note are its own text. They are filled in
 * where the note is used, never in the note itself.
 */
export const keepsBlanks = (path: string) => templateNotes.has(path) || promptNotes.has(path)
