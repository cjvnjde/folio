import type { Entry } from '../api'
import { promptNotes } from '../vault/noteFolders'

const live = (entries: Entry[], path: string, kind: Entry['kind']) =>
  entries.some((entry) => !entry.deleted && entry.kind === kind && entry.path === path)

/**
 * What the owner typed for the page or folder of a task, as its note has it: a page ends
 * in .md, and anything else is a folder. A name that is new becomes a page, unless it
 * ends with a slash.
 */
export function readTarget(typed: string, entries: Entry[]) {
  const path = typed.trim().replace(/^\/+/, '')
  const folder = path.replace(/\/+$/, '')
  if (!folder || folder !== path || /\.md$/i.test(path)) return folder
  const page = path + '.md'
  return live(entries, path, 'folder') && !live(entries, page, 'note') ? path : page
}

/** The other way round, for the field. */
export const writeTarget = (path: string) =>
  path && (/\.md$/i.test(path) ? path.replace(/\.md$/i, '') : path + '/')

/** What the field suggests. Prompts can't be written to. */
export const targets = (entries: Entry[]) =>
  entries
    .filter(({ kind, deleted, path }) => !deleted && kind !== 'asset' && !promptNotes.has(path + '/'))
    .map(({ path }) => writeTarget(path))
    .sort((a, b) => a.localeCompare(b))

/** Tells the owner what can change. */
export function explainTarget(path: string, entries: Entry[]) {
  if (!path) return ''
  if (promptNotes.has(path + '/')) return 'A task can’t write to saved prompts.'
  if (/\.md$/i.test(path))
    return live(entries, path, 'note')
      ? 'A run can change this page and nothing else.'
      : 'The first run makes this page. A run can’t change anything else.'
  return 'A run can add pages to this folder and change those that are there.'
}
