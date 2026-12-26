import type { Entry } from '../api'

// Paths of files in the vault: relative to its root, with "/" between names.
export const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1)
/** The name of a note, without the ending of its file. */
export const noteName = (path: string) => basename(path).replace(/\.md$/i, '')
export const dirname = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
/**
 * The same for two texts that look the same. A name or a text from a Mac can have a "u"
 * with a separate mark where another one has the letter "ü". Never write it into a note.
 */
export const oneForm = (text: string) => text.normalize('NFC')
export const join = (parent: string, name: string) => (parent ? `${parent}/${name}` : name)

// Page IDs survive renames and moves. Keep one stable path, independent of
// the folder used for ordinary attachments beside each note.
export const iconFolder = 'assets/page-icons'
export const iconPath = (id: string) => `${iconFolder}/${id}.png`

export function attachmentFolder(assets: string, path: string) {
  return assets || path.slice(0, path.lastIndexOf('/') + 1) + 'assets'
}

export function availableName(entries: Entry[], folder: string, name: string) {
  const path = folder ? `${folder}/${name}` : name
  const taken = new Set(entries.filter((e) => !e.deleted).map((e) => e.path))
  if (!taken.has(path)) return path
  const ext = path.match(/\.[^./]+$/)?.[0] ?? ''
  const stem = path.slice(0, path.length - ext.length)
  for (let i = 2; ; i++) {
    const candidate = `${stem} (${i})${ext}`
    if (!taken.has(candidate)) return candidate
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
