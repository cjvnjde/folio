import { File, FileImage, FileText, Folder, FolderOpen } from 'lucide-react'
import type { Entry, Vault } from '../types'

const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
export const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1)
export const dirname = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const join = (parent: string, name: string) => (parent ? `${parent}/${name}` : name)
export const label = (entry: Entry) =>
  entry.kind === 'note' ? basename(entry.path).replace(/\.md$/i, '') : basename(entry.path)
export const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function fileIcon(entry: Entry, expanded = false) {
  if (entry.kind === 'folder') return expanded ? FolderOpen : Folder
  if (entry.kind === 'note') return FileText
  return /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(entry.path) ? FileImage : File
}

export interface Tree {
  paths: Map<string, Entry>
  byId: Map<string, Entry>
  folders: Entry[]
  children: Map<string, Entry[]>
  trash: Entry[]
}

export function organize(entries: Entry[]): Tree {
  const children = new Map<string, Entry[]>()
  const paths = new Map<string, Entry>()
  const byId = new Map<string, Entry>()
  const folders: Entry[] = []
  const trash: Entry[] = []
  for (const entry of entries) {
    if (entry.deleted) {
      trash.push(entry)
      continue
    }
    byId.set(entry.id, entry)
    paths.set(entry.path, entry)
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
  if (entry.kind === 'note') {
    const text = await noteText(vault, entry.id)
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
    link.href = url
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } else {
    link.href = await vault.assetURL(entry.id)
  }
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
    if (source.kind === 'note') return vault.create(path, 'note', await noteText(vault, source.id))
    if (source.kind === 'asset') {
      const response = await fetch(await vault.assetURL(source.id))
      if (!response.ok) throw new Error(`Could not read ${source.path}.`)
      const blob = await response.blob()
      return vault.upload(new window.File([blob], basename(path), { type: blob.type }), dirname(path))
    }
    const folder = await vault.create(path, 'folder')
    const children = tree.children.get(source.path)
    if (children) {
      for (const child of children) await duplicateTo(child, join(folder.path, basename(child.path)))
    }
    return folder
  }

  try {
    return await duplicateTo(entry, destination)
  } catch (error) {
    if (entry.kind !== 'folder') throw error
    throw new Error(`Copy incomplete. Check ${destination}. ${message(error)}`)
  }
}
