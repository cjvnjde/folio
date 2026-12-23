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

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

/**
 * Where a link leads, from the way Markdown writes it: without the brackets,
 * escapes and entities that only the syntax needs. The server reads links the
 * same way, see pathSpan and decode in internal/links. An entity with another
 * name stays as it is, because nothing writes those into a path.
 */
export function linkTarget(written: string, wiki: boolean) {
  // In a table, the bar in front of a wiki link's label is escaped.
  if (wiki) return written.split('|', 1)[0].replace(/\\$/, '')
  return written
    .replace(/^<|>$/g, '')
    .replace(
      /\\([!-/:-@[-`{-~])|&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w+));/gi,
      (text, escaped?: string, decimal?: string, hex?: string, name = '') => {
        if (escaped) return escaped
        const code = decimal ? Number(decimal) : hex ? parseInt(hex, 16) : undefined
        if (code === undefined) return entities[name] ?? text
        return String.fromCodePoint(code && code <= 0x10ffff ? code : 0xfffd)
      },
    )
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
