import type { Entry } from '../../api'
import { sheetPath } from '../../vault/fileTypes'
import { resolve } from '../../vault/links'
import { noteName } from '../../vault/paths'
import { rangeAt } from './range'

// The names of places in a sheet and of what its cells link to. They need no engine.

/** A link in a cell to a note or file, as in the text of a note. */
const wiki = /^\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]$/
/** The note or file that a cell links to. */
export const linkedFile = (target: string) => wiki.exec(target.trim())?.[1]
/** A link in a cell as someone types it, with other words for it or without. */
export function typedLink(text: string): { target: string; label?: string } | undefined {
  const [, file, label] = wiki.exec(text.trim()) ?? []
  return file ? { target: `[[${file}]]`, label } : undefined
}

/** What to call the target of a link: a note goes by its name. */
export function linkName(target: string) {
  const file = linkedFile(target)
  return file === undefined ? target : noteName(file)
}

/** Gives the files that a link leads to. */
export type Resolve = (target: string) => Entry[]
/** Gives the sheets with a name or path, where the ending can stay out. */
export type FindSheets = (name: string) => Entry[]
/** Finds other sheets from a file. */
export const sheetsBeside =
  (
    path: string,
    entries: Entry[],
    find: Resolve = (target) => resolve(target, true, path, entries),
  ): FindSheets =>
  (name) => {
    const found = find(name)
    return (found.length ? found : find(`${name}.sheet`)).filter((entry) => sheetPath.test(entry.path))
  }

/** What the browser opens by itself. */
export const isAddress = (target: string) => /^(?:https?:\/\/|mailto:)/i.test(target)

/** The cell of a place such as Sheet1!A1:B2, with its tab. */
export function placeAt(place: string, tabs: string[]) {
  const at = place.lastIndexOf('!')
  const name =
    at < 0
      ? ''
      : place
          .slice(0, at)
          .replace(/^'(.*)'$/, '$1')
          .replaceAll("''", "'")
  const tab = at < 0 ? 0 : tabs.findIndex((tab) => tab.toLowerCase() === name.toLowerCase())
  const range = rangeAt(place.slice(at + 1))
  return tab < 0 || !range ? undefined : { tab, range }
}
/** The name of a tab as a formula writes it. */
export const tabInFormula = (name: string) =>
  /^[\p{L}_][\p{L}\p{N}_.]*$/u.test(name) && !rangeAt(name) ? name : `'${name.replaceAll("'", "''")}'`
