import type { Entry } from '../api'
import { oneForm } from '../lib/text'

// Paths of files in the vault: relative to its root, with "/" between names.
export const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1)
/** A path as people read it, and as wiki links have it: a note without the ending of its file. */
export const withoutEnding = (path: string) => path.replace(/\.md$/i, '')
/** The name of a note, without the ending of its file. */
export const noteName = (path: string) => withoutEnding(basename(path))
export const dirname = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const join = (parent: string, name: string) => (parent ? `${parent}/${name}` : name)

// Page IDs survive renames and moves. Keep one stable path, independent of
// the folder used for ordinary attachments beside each note.
export const iconFolder = 'assets/page-icons'

/** Whether a folder holds the files of notes, at any depth and at the root too. */
export const keepsFiles = (folder: string) => `/${folder}/`.includes('/assets/')
export const iconPath = (id: string) => `${iconFolder}/${id}.png`
/** The pictures that the owner keeps for icons, named by what they show. */
export const ownIconFolder = `${iconFolder}/own`

export function attachmentFolder(assets: string, path: string) {
  // A file that is an attachment itself has its own beside it.
  if (!assets && !/\.md$/i.test(path) && keepsFiles(dirname(path))) return dirname(path)
  return assets || path.slice(0, path.lastIndexOf('/') + 1) + 'assets'
}

/** Where a file goes that is added to a note: another note beside it, and the rest to the attachments. */
export function folderFor(file: string, assets: string, path: string) {
  return /\.md$/i.test(file) ? dirname(path) : attachmentFolder(assets, path)
}

/**
 * What is at a path. Without an exact match, it finds a file or folder whose name looks the
 * same, unless there are several. The server has the same rule in At of internal/tools.
 */
export function entryAt(entries: Entry[], path: string) {
  const live = entries.filter((entry) => !entry.deleted)
  const exact = live.find((entry) => entry.path === path)
  if (exact) return exact
  const form = oneForm(path)
  const alike = live.filter((entry) => oneForm(entry.path) === form)
  return alike.length === 1 ? alike[0] : undefined
}

/**
 * A path for a new file, with the folders that are there already as their names are written.
 * Place in internal/tools does the same.
 */
export function placed(entries: Entry[], path: string) {
  for (let folder = dirname(path); folder; folder = dirname(folder)) {
    const there = entryAt(entries, folder)
    if (there) return there.path + path.slice(folder.length)
  }
  return path
}

/** A path that nothing has yet, also in another form of its accents. */
export function availableName(entries: Pick<Entry, 'path' | 'deleted'>[], folder: string, name: string) {
  const path = folder ? `${folder}/${name}` : name
  const taken = new Set(entries.filter((e) => !e.deleted).map((e) => oneForm(e.path)))
  if (!taken.has(oneForm(path))) return path
  const ext = path.match(/\.[^./]+$/)?.[0] ?? ''
  const stem = path.slice(0, path.length - ext.length)
  for (let i = 2; ; i++) {
    const candidate = `${stem} (${i})${ext}`
    if (!taken.has(oneForm(candidate))) return candidate
  }
}

// Relative Markdown destinations use URL path segments. In particular, escape
// parentheses even in filenames with an unmatched opening or closing bracket.
export function relative(from: string, to: string) {
  const a = from.split('/').slice(0, -1),
    b = to.split('/')
  while (a.length && a[0] === b[0]) {
    a.shift()
    b.shift()
  }
  return (
    '../'.repeat(a.length) +
    b.map((s) => encodeURIComponent(s).replaceAll('(', '%28').replaceAll(')', '%29')).join('/')
  )
}

export function noteLink(from: string, to: string) {
  const title = noteName(to) || to
  const label = title.replace(/[\\[\]*_`~<>|]/g, '\\$&')
  return `[${label}](${relative(from, to)})`
}

// Wiki paths start at the root unless explicitly relative. A bare name
// tries the root first, then a sibling, which is also where we create it.
export function linkPath(target: string, wiki: boolean, source: string) {
  const raw = target.trim().split(/[?#]/, 1)[0]
  if (!raw || /%(?:2f|5c)/i.test(raw)) return
  let name: string
  try {
    name = decodeURIComponent(raw)
  } catch {
    return
  }
  if (/^\/\/|[:\\\x00-\x1f]|(?:^|\/)\.{0,2}$/.test(name)) return
  const folder = source.slice(0, source.lastIndexOf('/') + 1)
  const relative = !name.startsWith('/') && (!wiki || /^\.{1,2}\//.test(name))
  const parts: string[] = []
  for (const part of ((relative ? folder : '') + name).split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.pop()) return
    } else parts.push(part)
  }
  const path = parts.join('/')
  const sibling = wiki && !name.includes('/') ? folder + name : undefined
  return { path, sibling }
}

export function missingNotePath(target: string, wiki: boolean, source: string) {
  const location = linkPath(target, wiki, source)
  if (!location) return
  const path = location.sibling ?? location.path
  return /\.md$/i.test(path) ? path : path + '.md'
}
