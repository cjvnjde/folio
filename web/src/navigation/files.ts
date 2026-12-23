import type { Entry } from '../api'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { basename, dirname, iconPath, join } from '../vault/paths'
import { saveNote } from '../vault/saveNote'
import type { Tree } from './tree'

async function noteText(vault: Vault, id: string) {
  return vault.doc?.id === id ? vault.doc.text : (await vault.read(id)).text
}

export async function download(vault: Vault, entry: Entry) {
  saveNote(entry.path, await noteText(vault, entry.id))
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
    throw new Error(`Copy incomplete. Check ${destination}. ${errorMessage(error)}`, { cause: error })
  }
}
