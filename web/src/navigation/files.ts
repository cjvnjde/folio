import { FileText, Folder, FolderOpen } from 'lucide-react'
import { splitTitle } from '../title'
import { iconFolder, iconPath } from '../pageIcons'
import type { Entry } from '../api'
import type { Vault } from '../sync/types'

const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
export const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1)
export const dirname = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const join = (parent: string, name: string) => (parent ? `${parent}/${name}` : name)
export const label = (entry: Entry) =>
  entry.kind === 'note' ? basename(entry.path).replace(/\.md$/i, '') : basename(entry.path)
export const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function presentation(entry: Entry, expanded = false) {
  const name = label(entry)
  return entry.kind === 'folder'
    ? { title: name, icon: '', Glyph: expanded ? FolderOpen : Folder }
    : { ...splitTitle(name), Glyph: FileText }
}

export interface Tree {
  paths: Map<string, Entry>
  byId: Map<string, Entry>
  folders: Entry[]
  children: Map<string, Entry[]>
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
    if (entry.kind === 'folder' && entry.path === iconFolder) {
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

export function organize(entries: Entry[], assets: string): Tree {
  const storage = storageFolders(entries, assets)
  const children = new Map<string, Entry[]>()
  const paths = new Map<string, Entry>()
  const byId = new Map<string, Entry>()
  const folders: Entry[] = []
  const trash: Entry[] = []
  for (const entry of entries) {
    // Hidden paths are still occupied for create, rename and move.
    if (!entry.deleted) paths.set(entry.path, entry)
    if (entry.kind === 'folder' && (entry.deleted ? storage.deleted : storage.live).has(entry.path))
      continue
    if (entry.deleted) {
      trash.push(entry)
      continue
    }
    if (entry.kind === 'asset') continue
    byId.set(entry.id, entry)
    if (entry.kind === 'folder') folders.push(entry)
    const parent = dirname(entry.path)
    const siblings = children.get(parent)
    if (siblings) siblings.push(entry)
    else children.set(parent, [entry])
  }
  const compare = (a: Entry, b: Entry) => order.compare(a.path, b.path)
  for (const siblings of children.values()) {
    siblings.sort((a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || compare(a, b))
  }
  return { paths, byId, folders: folders.sort(compare), children, trash: trash.sort(compare) }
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
    return 'Enter a name without slashes.'
  }
  if (folder && tree.paths.get(folder)?.kind !== 'folder')
    return 'The destination folder no longer exists.'
  if (entry && invalidParent(entry, folder)) return 'Cannot move a folder into itself.'
  const other = tree.paths.get(join(folder, name))
  if (other && other.id !== entry?.id) return 'This name is already taken. Choose a different name.'
}

async function noteText(vault: Vault, id: string) {
  return vault.doc?.id === id ? vault.doc.text : (await vault.read(id)).text
}

export async function download(vault: Vault, entry: Entry) {
  const link = document.createElement('a')
  link.download = basename(entry.path)
  const text = await noteText(vault, entry.id)
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
  link.href = url
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  link.click()
}

export async function duplicate(vault: Vault, tree: Tree, entry: Entry) {
  const name = basename(entry.path)
  const dot = entry.kind === 'folder' ? -1 : name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  let destination: string
  let copy = 1
  do {
    destination = join(dirname(entry.path), `${stem} copy${copy === 1 ? '' : ` ${copy}`}${ext}`)
    copy++
  } while (tree.paths.has(destination))

  async function duplicateTo(source: Entry, path: string): Promise<Entry> {
    if (source.kind === 'note') {
      const note = await vault.create(path, 'note', await noteText(vault, source.id))
      const image = tree.paths.get(iconPath(source.id))
      if (image?.kind === 'asset') await duplicateTo(image, iconPath(note.id))
      return note
    }
    if (source.kind === 'asset') {
      const response = await fetch(await vault.assetURL(source.id))
      if (!response.ok) throw new Error(`Could not read ${source.path}.`)
      const blob = await response.blob()
      return vault.upload(new window.File([blob], basename(path), { type: blob.type }), dirname(path))
    }
    return vault.create(path, 'folder')
  }

  try {
    const copy = await duplicateTo(entry, destination)
    if (entry.kind === 'folder') {
      // Copy hidden attachments too, so relative links keep working.
      const prefix = `${entry.path}/`
      const descendants: string[] = []
      for (const path of tree.paths.keys()) {
        if (path.startsWith(prefix)) descendants.push(path)
      }
      for (const path of descendants.sort()) {
        await duplicateTo(tree.paths.get(path)!, destination + path.slice(entry.path.length))
      }
    }
    return copy
  } catch (error) {
    if (entry.kind !== 'folder') throw error
    throw new Error(`Copy incomplete. Check ${destination}. ${message(error)}`)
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
