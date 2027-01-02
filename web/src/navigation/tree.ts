import { File, FileText, Film, Folder, FolderDot, FolderOpen, Image } from 'lucide-react'
import { imagePath, videoPath } from '../vault/fileTypes'
import type { HiddenChoices } from '../vault/hidden'
import { splitTitle, label } from '../vault/titles'
import { automationNotes, skillNotes } from '../vault/noteFolders'
import { isProject } from '../vault/projects'
import { iconFolder, basename, dirname, join, ownIconFolder } from '../vault/paths'
import { byName, oneForm } from '../lib/text'
import type { Entry } from '../api'
import { deletionTime, newestFirst } from '../vault/dates'
import { nameProblems } from '../vault/validation'

/** How an entry looks in a list. A project folder has the icon of its project note. */
export function presentation(entry: Entry, expanded = false, project?: Entry) {
  const name = label(entry)
  if (entry.kind === 'note') return { ...splitTitle(name), Glyph: FileText }
  if (entry.kind === 'asset') {
    const Glyph = imagePath.test(name) ? Image : videoPath.test(name) ? Film : File
    return { title: name, icon: '', Glyph }
  }
  if (project) return { title: name, icon: splitTitle(label(project)).icon, Glyph: FolderDot }
  return { title: name, icon: '', Glyph: expanded ? FolderOpen : Folder }
}

/** Why an entry is hidden. */
interface Hidden {
  /** What is hidden: the entry itself, or the outermost folder that hides all that is in it. */
  by: Entry
  /** The owner hid it. Otherwise, Folio does by itself. */
  owner: boolean
}

export interface Tree {
  paths: Map<string, Entry>
  /** All that can have a row, also what is hidden. */
  byId: Map<string, Entry>
  /** The folders to choose from, without those that Folio hides. What the owner hid comes last. */
  folders: Entry[]
  children: Map<string, Entry[]>
  /** The project notes by their folders, which stand for them while they are hidden. */
  projects: Map<string, Entry>
  /** The hidden entries by ID. */
  hidden: Map<string, Hidden>
  /** Hidden entries temporarily shown for the open note, by ID. */
  shown: ReadonlySet<string>
  /** What Folio hides as long as the owner doesn't say otherwise, by ID. */
  tucked: Set<string>
  /** Whether hidden entries have rows now. */
  showsHidden: boolean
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

interface TreeOptions {
  sort?: Sort
  /** What the owner hid or shows. */
  choices?: HiddenChoices
  showsHidden?: boolean
  /** The open page, whose hidden note and hidden folders still get rows. */
  active?: string
}

// The pictures of page icons belong to the app. Moving one would take it from its page.
const isIcon = (path: string) => path === iconFolder || path.startsWith(`${iconFolder}/`)
const none: ReadonlySet<string> = new Set()

export function organize(
  entries: Entry[],
  assets: string,
  { sort = 'name', choices = new Map(), showsHidden = false, active = '' }: TreeOptions = {},
): Tree {
  const storage = storageFolders(entries, assets)
  const children = new Map<string, Entry[]>()
  const paths = new Map<string, Entry>()
  const byId = new Map<string, Entry>()
  const projects = new Map<string, Entry>()
  const trash: Entry[] = []
  for (const entry of entries) {
    if (entry.deleted) {
      if (entry.kind !== 'folder' || !storage.deleted.has(entry.path)) trash.push(entry)
      continue
    }
    // Hidden paths are still occupied for create, rename and move.
    paths.set(entry.path, entry)
    if (isIcon(entry.path)) continue
    byId.set(entry.id, entry)
    const parent = dirname(entry.path)
    // One at the root has no folder that could stand for it.
    if (parent && isProject(entry)) projects.set(parent, entry)
    const siblings = children.get(parent)
    if (siblings) siblings.push(entry)
    else children.set(parent, [entry])
  }
  // Nothing is in this folder but the icons.
  const icons = paths.get(dirname(iconFolder))
  if (icons && paths.has(iconFolder) && !children.has(icons.path)) {
    byId.delete(icons.id)
    const root = children.get('')!.filter((entry) => entry !== icons)
    if (root.length) children.set('', root)
    else children.delete('')
  }

  const tucked = new Set<string>()
  const hidden = new Map<string, Hidden>()
  // What is in a hidden folder is hidden because of that folder.
  function hide(folder: string, around?: Hidden) {
    const kept = storage.live.has(folder)
    for (const entry of children.get(folder) ?? []) {
      const usual =
        entry.kind === 'note'
          ? projects.get(folder) === entry
          : entry.kind === 'folder' &&
              !folder &&
              (skillNotes.is(entry.path) || automationNotes.is(entry.path))
            ? true
            : // What is in a folder of attachments goes with it.
              !kept && (entry.kind === 'asset' || storage.live.has(entry.path))
      if (usual) tucked.add(entry.id)
      const choice = choices.get(entry.id)
      const reason = around ?? ((choice ?? usual) ? { by: entry, owner: !!choice } : undefined)
      if (reason) hidden.set(entry.id, reason)
      if (entry.kind === 'folder') hide(entry.path, reason)
    }
  }
  hide('')

  const compare = (a: Entry, b: Entry) => byName(a.path, b.path)
  for (const siblings of children.values()) {
    siblings.sort(
      (a, b) =>
        Number(b.kind === 'folder') - Number(a.kind === 'folder') ||
        (sort === 'edited' && a.kind !== 'folder' && newestFirst(a, b)) ||
        compare(a, b),
    )
  }
  const ofOwner = ({ id }: Entry) => !!hidden.get(id)?.owner
  const folders = [...byId.values()]
    .filter((entry) => entry.kind === 'folder' && (!hidden.has(entry.id) || ofOwner(entry)))
    .sort((a, b) => Number(ofOwner(a)) - Number(ofOwner(b)) || compare(a, b))
  trash.sort((a, b) => deletionTime(b) - deletionTime(a) || compare(a, b))
  const tree: Tree = {
    paths,
    byId,
    folders,
    children,
    projects,
    hidden,
    shown: none,
    tucked,
    showsHidden,
    trash,
  }
  return active ? withActive(tree, active) : tree
}

// The row that stands for the open note: the note itself, or its folder for a project note.
function activeTarget(tree: Pick<Tree, 'byId' | 'paths' | 'projects'>, active: string) {
  const entry = tree.byId.get(active)
  if (!entry || entry.kind !== 'note') return undefined
  const folder = dirname(entry.path)
  return tree.projects.get(folder) === entry ? tree.paths.get(folder) : entry
}

function activeShown(
  tree: Pick<Tree, 'byId' | 'paths' | 'projects' | 'hidden' | 'showsHidden'>,
  active: string,
) {
  if (!active || tree.showsHidden) return none
  const target = activeTarget(tree, active)
  if (!target || !tree.hidden.has(target.id)) return none
  const shown = new Set<string>()
  for (let at = target.path; at; at = dirname(at)) {
    const ancestor = tree.paths.get(at)
    if (ancestor && tree.hidden.has(ancestor.id)) shown.add(ancestor.id)
  }
  return shown
}

/** Shows the open hidden note and its hidden ancestor folders without revealing other hidden items. */
export function withActive(tree: Tree, active: string): Tree {
  const shown = activeShown(tree, active)
  if (!shown.size && !tree.shown.size) return tree
  if (shown.size === tree.shown.size && [...shown].every((id) => tree.shown.has(id))) return tree
  return { ...tree, shown }
}

/** Whether an entry stays visible in the tree if hidden while this note is open. */
export function staysIfHidden(tree: Tree, active: string, entry: Entry) {
  const target = activeTarget(tree, active)
  return !!target && (entry.id === target.id || invalidParent(entry, target.path))
}

/** Whether an entry has a row while all folders around it are open. */
export const hasRow = (tree: Tree, { id }: Pick<Entry, 'id'>) =>
  tree.byId.has(id) && (tree.showsHidden || !tree.hidden.has(id) || tree.shown.has(id))

/** The file if the tree can show where it is. An attachment has no place there without a row. */
export function placed(tree: Tree, id: string) {
  const entry = tree.byId.get(id)
  if (entry && (entry.kind !== 'asset' || hasRow(tree, entry))) return entry
}

/** What the choices have to become for these entries to be hidden, or to show again. */
export const hidingOf = (tree: Tree, entries: Entry[], hide: boolean) =>
  entries.map(({ id }) => [id, tree.tucked.has(id) === hide ? undefined : hide] as const)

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

/** The path of the row that stands for an entry: its own, or that of the closest folder with one. */
export function rowPath(tree: Tree, path: string) {
  for (let at = path; at; at = dirname(at)) {
    const entry = tree.paths.get(at)
    if (!entry || hasRow(tree, entry)) return at
  }
  return ''
}

/** What has a row in a folder. */
export const rowsIn = (tree: Tree, folder: string) =>
  tree.children.get(folder)?.filter((entry) => hasRow(tree, entry)) ?? []

/** Whether a path is strictly inside this folder (or anywhere in the vault when empty). */
export const inFolder = (path: string, folder: string) => !folder || path.startsWith(folder + '/')

/** Whether a path is this folder itself or inside it (or anywhere in the vault when empty). */
export const withinFolder = (path: string, folder: string) =>
  !folder || path === folder || path.startsWith(folder + '/')

/** The folders from the root of the vault down to this path, inclusive. */
export function ancestorsOf(tree: Tree, path: string) {
  const chain: Entry[] = []
  for (let at = path; at; at = dirname(at)) {
    const entry = tree.paths.get(at)
    if (entry) chain.push(entry)
  }
  return chain.reverse()
}

/** The closest visible ancestor folder of a path that still exists in the tree. */
export function nearestVisibleFolder(tree: Tree, path: string) {
  for (let at = dirname(path); at; at = dirname(at)) {
    const entry = tree.paths.get(at)
    if (entry?.kind === 'folder' && hasRow(tree, entry)) return entry
  }
}

/** The entries whose folders are all open, from top to bottom, under `root`. */
export function visibleRows(tree: Tree, expanded: Set<string>, root = '') {
  const rows: Row[] = []
  function walk(folder: string, level: number) {
    const entries = rowsIn(tree, folder)
    entries.forEach((entry, index) => {
      rows.push({ entry, level, position: index + 1, count: entries.length })
      if (entry.kind === 'folder' && expanded.has(entry.id)) walk(entry.path, level + 1)
    })
  }
  walk(root, 1)
  return rows
}
