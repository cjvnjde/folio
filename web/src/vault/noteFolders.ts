import type { Entry } from '../api'
import { byName } from '../lib/text'
import { label } from './titles'

/** A folder at the root of the vault whose notes have a purpose of their own. */
function noteFolder(name: string) {
  const lower = name.toLowerCase()
  const start = lower + '/'
  const has = (path: string) => path.toLowerCase().startsWith(start)
  const is = (path: string) => path.toLowerCase() === lower
  return {
    name,
    is,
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
export const skillNotes = noteFolder('Skills')
export const automationNotes = noteFolder('Automations')

/**
 * Whether the {{blanks}} and dates in a note are its own text. They are filled in
 * where the note is used, never in the note itself.
 */
export const keepsBlanks = (path: string) =>
  templateNotes.has(path) || skillNotes.has(path) || automationNotes.has(path)
