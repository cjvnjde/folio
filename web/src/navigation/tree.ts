import { FileText, Folder, FolderDot, FolderOpen } from 'lucide-react'
import { splitTitle, label } from '../vault/titles'
import { isProject } from '../vault/projects'
import { iconFolder, basename, dirname, join, ownIconFolder } from '../vault/paths'
import { byName, oneForm } from '../lib/text'
import type { Entry } from '../api'
import { deletionTime, newestFirst } from '../vault/dates'
import { nameProblems } from '../vault/validation'

/** How an entry looks in a list. A project folder has the icon of its project note. */
export function presentation(entry: Entry, expanded = false, project?: Entry) {
  const name = label(entry)
  if (entry.kind !== 'folder') return { ...splitTitle(name), Glyph: FileText }
  if (project) return { title: name, icon: splitTitle(label(project)).icon, Glyph: FolderDot }
  return { title: name, icon: '', Glyph: expanded ? FolderOpen : Folder }
}

export interface Tree {
  paths: Map<string, Entry>
  byId: Map<string, Entry>
  folders: Entry[]
  children: Map<string, Entry[]>
  /** The project notes by their folders. They have no row of their own, see `rowPath`. */
  projects: Map<string, Entry>
  /** What was deleted last comes first. */
  trash: Entry[]
}

// Only suppress branches that actually store attachments. A note or a user
// folder alongside the attachments keeps its entire path visible.
function storageFolders(entries: Entry[], assets: string) {
  const live = new Set<string>()
  const deleted = new Set<string>()
  const prefix = `${assets}/`
  for (const entry of entries) {
    const storage = entry.deleted ? deleted : live
    // Keep the reserved branch out of the tree even after its last icon is removed.
    if (entry.kind === 'folder' && (entry.path === iconFolder || entry.path === ownIconFolder)) {
      storage.add(entry.path)
      storage.add(iconFolder)
      storage.add(dirname(iconFolder))
      continue
    }
    if (entry.kind !== 'asset') continue
    if (assets ? !entry.path.startsWith(prefix) : !`/${entry.path}`.includes('/assets/')) continue
    for (let folder = dirname(entry.path); folder; folder = dirname(folder)) {
      if (storage.has(folder)) break
      storage.add(folder)
      if (!assets && basename(folder) === 'assets') break
    }
  }
  if (live.size || deleted.size) {
    for (const entry of entries) {
      const storage = entry.deleted ? deleted : live
      if (entry.kind === 'asset' || (entry.kind === 'folder' && storage.has(entry.path))) continue
      let parent = dirname(entry.path)
      while (storage.delete(parent)) parent = dirname(parent)
    }
  }
  return { live, deleted }
}

/** How the notes in a folder are sorted. Folders always go by name. */
export type Sort = 'name' | 'edited'

export function organize(entries: Entry[], assets: string, sort: Sort = 'name'): Tree {
  const storage = storageFolders(entries, assets)
  const children = new Map<string, Entry[]>()
  const paths = new Map<string, Entry>()
  const byId = new Map<string, Entry>()
  const projects = new Map<string, Entry>()
  const folders: Entry[] = []
  const trash: Entry[] = []
  for (const entry of entries) {
    // Hidden paths are still occupied for create, rename and move.
    if (!entry.deleted) paths.set(entry.path, entry)
    if (entry.kind === 'folder' && (entry.deleted ? storage.deleted : storage.live).has(entry.path)) continue
    if (entry.deleted) {
      trash.push(entry)
      continue
    }
    if (entry.kind === 'asset') continue
    byId.set(entry.id, entry)
    if (entry.kind === 'folder') folders.push(entry)
    const parent = dirname(entry.path)
    if (isProject(entry)) projects.set(parent, entry)
    const siblings = children.get(parent)
    if (siblings) siblings.push(entry)
    else children.set(parent, [entry])
  }
  const compare = (a: Entry, b: Entry) => byName(a.path, b.path)
  for (const siblings of children.values()) {
    siblings.sort(
      (a, b) =>
        Number(b.kind === 'folder') - Number(a.kind === 'folder') ||
        (sort === 'edited' && a.kind === 'note' && newestFirst(a, b)) ||
        compare(a, b),
    )
  }
  folders.sort(compare)
  trash.sort((a, b) => deletionTime(b) - deletionTime(a) || compare(a, b))
  return { paths, byId, folders, children, projects, trash }
}

export function filename(name: string, kind: Entry['kind'], original = '') {
  const trimmed = name.trim()
  if (kind !== 'note' || /\.md$/i.test(trimmed)) return trimmed
  return trimmed + (original.match(/\.md$/i)?.[0] ?? '.md')
}

export function invalidParent(entry: Entry, folder: string) {
  return entry.kind === 'folder' && (folder === entry.path || folder.startsWith(entry.path + '/'))
}

export function pathError(tree: Tree, folder: string, name: string, entry?: Entry) {
  if (!name || name === '.' || name === '..' || name.toLowerCase() === '.md' || /[\\/]/.test(name)) {
    return nameProblems.slash
  }
  if (folder && tree.paths.get(folder)?.kind !== 'folder') return 'The destination folder no longer exists.'
  if (entry && invalidParent(entry, folder)) return nameProblems.inside
  const form = oneForm(name)
  const other =
    tree.paths.get(join(folder, name)) ??
    // On some servers, a name in another form of its accents would be a second file.
    tree.children.get(folder)?.find(({ id, path }) => id !== entry?.id && oneForm(basename(path)) === form)
  if (other && other.id !== entry?.id) return nameProblems.taken
}

/** Why these entries can't move to a folder together. Those that are in it already stay. */
export function moveError(tree: Tree, folder: string, entries: Entry[]) {
  const names = new Set<string>()
  for (const entry of entries) {
    if (dirname(entry.path) === folder) continue
    const name = basename(entry.path)
    const error = pathError(tree, folder, name, entry)
    if (error) return error
    if (names.has(oneForm(name))) return nameProblems.taken
    names.add(oneForm(name))
  }
}

// Entries without a selected ancestor: moving or trashing a folder already
// takes its contents along.
export function outermost(entries: Entry[]) {
  const folders = new Set(entries.filter((e) => e.kind === 'folder').map((e) => e.path))
  return entries.filter((entry) => {
    for (let parent = dirname(entry.path); parent; parent = dirname(parent))
      if (folders.has(parent)) return false
    return true
  })
}

/** A line of the tree, with what a screen reader says about its place. */
export interface Row {
  entry: Entry
  level: number
  position: number
  count: number
}

/** The project note that is opened from its folder. One that is in no folder has a row like any note. */
function folded(tree: Tree, folder: string) {
  return folder ? tree.projects.get(folder) : undefined
}

/** The path of the row that stands for an entry: for a project note, its folder. */
export function rowPath(tree: Tree, path: string) {
  const folder = dirname(path)
  return folded(tree, folder)?.path === path ? folder : path
}

/** The entries whose folders are all open, from top to bottom. */
export function visibleRows(tree: Tree, expanded: Set<string>) {
  const rows: Row[] = []
  function walk(folder: string, level: number) {
    const project = folded(tree, folder)
    const all = tree.children.get(folder)
    const entries = project ? all?.filter((entry) => entry !== project) : all
    entries?.forEach((entry, index) => {
      rows.push({ entry, level, position: index + 1, count: entries.length })
      if (entry.kind === 'folder' && expanded.has(entry.id)) walk(entry.path, level + 1)
    })
  }
  walk('', 1)
  return rows
}
