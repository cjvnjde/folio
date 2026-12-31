import type { Entry } from '../api'
import { automationNotes, skillNotes } from '../vault/noteFolders'
import { entryAt, withoutEnding } from '../vault/paths'

const live = (entries: Entry[], path: string, kind: Entry['kind']) => entryAt(entries, path)?.kind === kind

/**
 * What the owner typed for the note or folder that a task writes to, as its prompt has it:
 * a note ends in .md, and anything else is a folder. A name that is new becomes a note,
 * unless it ends with a slash.
 */
export function readTarget(typed: string, entries: Entry[]) {
  const path = typed.trim().replace(/^\/+/, '')
  const folder = path.replace(/\/+$/, '')
  if (!folder || folder !== path || /\.md$/i.test(path)) return folder
  const note = path + '.md'
  return live(entries, path, 'folder') && !live(entries, note, 'note') ? path : note
}

/** The other way round, for the field. */
export const writeTarget = (path: string) => path && (/\.md$/i.test(path) ? withoutEnding(path) : path + '/')

const protectedTarget = (path: string) => automationNotes.has(path + '/') || skillNotes.has(path + '/')

/** What the field suggests. Automations and skills can't be written to. */
export const targets = (entries: Entry[]) =>
  entries
    .filter(({ kind, deleted, path }) => !deleted && kind !== 'asset' && !protectedTarget(path))
    .map(({ path }) => writeTarget(path))
    .sort((a, b) => a.localeCompare(b))

/** Tells the owner what can change. */
export function explainTarget(path: string, entries: Entry[]) {
  if (!path) return ''
  if (automationNotes.has(path + '/')) return 'An automation can’t write to automations.'
  if (skillNotes.has(path + '/')) return 'An automation can’t write to skills.'
  if (/\.md$/i.test(path))
    return live(entries, path, 'note')
      ? 'A run can change this note and nothing else.'
      : 'The first run makes this note. A run can’t change anything else.'
  return 'A run can add notes to this folder and change those that are there.'
}
