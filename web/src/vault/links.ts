import type { Entry } from '../api'
import { showsInNote } from './fileTypes'
import { basename, linkPath, noteName, withoutEnding } from './paths'
import { deletionTime } from './dates'
import { byName, oneForm } from '../lib/text'

interface LinkIndex {
  paths: Map<string, Entry[]>
  names: Map<string, Entry[]>
}

function add(files: Map<string, Entry[]>, name: string, entry: Entry) {
  const group = files.get(name)
  if (group) group.push(entry)
  else files.set(name, [entry])
}

const indexes = new WeakMap<Entry[], LinkIndex>()

function index(entries: Entry[]) {
  let found = indexes.get(entries)
  if (found) return found
  found = { paths: new Map(), names: new Map() }
  for (const entry of entries) {
    if (entry.deleted || entry.kind === 'folder') continue
    found.paths.set(entry.path, [entry])
    add(found.names, basename(entry.path), entry)
  }
  indexes.set(entries, found)
  return found
}

const formIndexes = new WeakMap<Entry[], LinkIndex>()

// The same files by oneForm of their names. Only links that lead nowhere otherwise need it.
function indexForms(entries: Entry[]) {
  let found = formIndexes.get(entries)
  if (found) return found
  found = { paths: new Map(), names: new Map() }
  for (const [path, [entry]] of index(entries).paths) {
    const form = oneForm(path)
    add(found.paths, form, entry)
    add(found.names, basename(form), entry)
  }
  formIndexes.set(entries, found)
  return found
}

function find({ paths, names }: LinkIndex, path: string, sibling?: string) {
  const at = (files: Map<string, Entry[]>, name: string) => files.get(name) ?? files.get(name + '.md')
  return at(paths, path) ?? (sibling && (at(paths, sibling) ?? at(names, path)))
}

/**
 * A miss, a unique target, or all ambiguous matches for the chooser. The server has to
 * find the same, see resolve in internal/links/links.go.
 */
export function resolve(target: string, wiki: boolean, sourcePath: string, entries: Entry[]): Entry[] {
  if (target.trim().startsWith('#')) return index(entries).paths.get(sourcePath) ?? []
  const location = linkPath(target, wiki, sourcePath)
  if (!location) return []
  const { path, sibling } = location
  return (
    find(index(entries), path, sibling) ||
    find(indexForms(entries), oneForm(path), sibling && oneForm(sibling)) ||
    []
  )
}

const trashedIndexes = new WeakMap<Entry[], LinkIndex>()

function indexTrashed(entries: Entry[]) {
  let found = trashedIndexes.get(entries)
  if (found) return found
  found = { paths: new Map(), names: new Map() }
  for (const entry of entries) {
    if (!entry.deleted || entry.kind === 'folder') continue
    const form = oneForm(entry.path)
    add(found.paths, form, entry)
    add(found.names, basename(form), entry)
  }
  trashedIndexes.set(entries, found)
  return found
}

/**
 * Matching files in the trash when a link has no live target, newest deleted first.
 * A bare wiki link matches any trashed file with that name, regardless of folder.
 */
export function resolveTrashed(target: string, wiki: boolean, sourcePath: string, entries: Entry[]): Entry[] {
  if (target.trim().startsWith('#')) return []
  const location = linkPath(target, wiki, sourcePath)
  if (!location) return []
  const { path, sibling } = location
  const { paths, names } = indexTrashed(entries)
  const form = oneForm(path)
  const at = (files: Map<string, Entry[]>, name: string) => files.get(name) ?? files.get(name + '.md')
  const found = sibling ? at(names, form) : at(paths, form)
  if (!found?.length) return []
  return [...found].sort((a, b) => deletionTime(b) - deletionTime(a) || byName(a.path, b.path))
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

// Wiki links keep names as written, escaping only what would end or split them,
// and a blank at the start or end, which doesn't count.
export function wikiPath(path: string) {
  return path.replace(/[%#?\[\]|]|^\s|\s$/g, encodeURIComponent)
}

// The shortest wiki path that opens this file and no other: its name if possible.
export function wikiTarget(entry: Entry, source: string, entries: Entry[]) {
  const path = wikiPath(entry.kind === 'note' ? withoutEnding(entry.path) : entry.path)
  const target = [path.slice(path.lastIndexOf('/') + 1), path].find((target) => {
    const found = resolve(target, true, source, entries)
    return found.length === 1 && found[0].id === entry.id
  })
  return target ?? wikiPath(entry.path)
}

export function dragLink(entry: Entry, source: string, entries: Entry[]) {
  const embed = entry.kind === 'asset' && showsInNote(entry.path)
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

/** The name of the note or file at an address, for a link whose text is only the address. */
export function nameFor(text: string, address: string) {
  if (/^[a-z][a-z\d+.-]*:/i.test(address)) return
  const path = (written: string) => '/' + decodeFragment(written.trim().replace(/#.*$/, ''))
  const name = noteName(path(address))
  if (text !== name && path(address).endsWith(path(text))) return name
}
