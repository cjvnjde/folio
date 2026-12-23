import type { Entry } from '../api'
import { picturePath } from './fileTypes'
import { linkPath } from './paths'

interface LinkIndex {
  paths: Map<string, Entry>
  names: Map<string, Entry[]>
}

const indexes = new WeakMap<Entry[], LinkIndex>()

function index(entries: Entry[]) {
  let found = indexes.get(entries)
  if (found) return found
  found = { paths: new Map(), names: new Map() }
  for (const entry of entries) {
    if (entry.deleted || entry.kind === 'folder') continue
    found.paths.set(entry.path, entry)
    const name = entry.path.slice(entry.path.lastIndexOf('/') + 1)
    const group = found.names.get(name)
    if (group) group.push(entry)
    else found.names.set(name, [entry])
  }
  indexes.set(entries, found)
  return found
}

/** A miss, a unique target, or all ambiguous basename matches for the chooser. */
export function resolve(target: string, wiki: boolean, sourcePath: string, entries: Entry[]): Entry[] {
  const { paths, names } = index(entries)
  if (target.trim().startsWith('#')) {
    const current = paths.get(sourcePath)
    return current ? [current] : []
  }
  const location = linkPath(target, wiki, sourcePath)
  if (!location) return []
  const { path, sibling } = location
  const explicit = paths.get(path) ?? paths.get(path + '.md')
  if (explicit) return [explicit]
  if (!sibling) return []
  const nearby = paths.get(sibling) ?? paths.get(sibling + '.md')
  if (nearby) return [nearby]
  return names.get(path) ?? names.get(path + '.md') ?? []
}

/** Whether a link to a file in the vault leads nowhere. */
export function missing(target: string, wiki: boolean, sourcePath: string, entries: Entry[]) {
  return entries.length > 0 && !resolve(target, wiki, sourcePath, entries).length
}

// Wiki links keep names as written, escaping only what would end or split them.
export function wikiPath(path: string) {
  return path.replace(/[%#?\[\]|]/g, encodeURIComponent)
}

// The shortest wiki path that opens this file and no other: its name if possible.
export function wikiTarget(entry: Entry, source: string, entries: Entry[]) {
  const path = wikiPath(entry.kind === 'note' ? entry.path.replace(/\.md$/i, '') : entry.path)
  const target = [path.slice(path.lastIndexOf('/') + 1), path].find((target) => {
    const found = resolve(target, true, source, entries)
    return found.length === 1 && found[0].id === entry.id
  })
  return target ?? wikiPath(entry.path)
}

export function dragLink(entry: Entry, source: string, entries: Entry[]) {
  const embed = entry.kind === 'asset' && (picturePath.test(entry.path) || /\.html?$/i.test(entry.path))
  return `${embed ? '!' : ''}[[${wikiTarget(entry, source, entries)}]]`
}

/** The heading or block a link points at. Text with a stray "%" is taken as written. */
export function decodeFragment(hash: string) {
  try {
    return decodeURIComponent(hash)
  } catch {
    return hash
  }
}
