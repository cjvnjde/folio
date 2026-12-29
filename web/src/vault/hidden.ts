import type { Entry } from '../api'
import { dirname } from './paths'

/**
 * What the owner chose for files and folders, by their IDs: to hide them, or with `false` to show
 * what Folio hides by itself, such as a folder of attachments (see organize in navigation/tree.ts).
 */
export type HiddenChoices = ReadonlyMap<string, boolean>

/**
 * Tells which files the owner hid, by themselves or with a folder around them. They are still
 * found, but after all others.
 */
export function hiddenByOwner(entries: Entry[], choices: HiddenChoices) {
  const paths = new Set<string>()
  if (choices.size)
    for (const { id, path, deleted } of entries) if (!deleted && choices.get(id)) paths.add(path)
  return ({ path }: Pick<Entry, 'path'>) => {
    if (paths.size) for (let at = path; at; at = dirname(at)) if (paths.has(at)) return true
    return false
  }
}

/** The same list with what is hidden at its end. */
export const hiddenLast = <T>(list: T[], hidden: (item: T) => boolean) => [
  ...list.filter((item) => !hidden(item)),
  ...list.filter(hidden),
]
