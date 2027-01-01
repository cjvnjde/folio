import type { Entry } from '../api'
import { errorMessage } from '../lib/errors'
import { copyAsset } from '../sync/copyAsset'
import type { Vault } from '../sync/types'
import { notify } from '../ui/Toasts'
import { basename, dirname, iconPath, join } from '../vault/paths'
import { saveNote } from '../vault/saveNote'
import { outermost, presentation, type Tree } from './tree'

async function noteText(vault: Vault, id: string) {
  return vault.doc?.id === id ? vault.doc.text : (await vault.read(id)).text
}

export async function download(vault: Vault, entry: Entry) {
  saveNote(entry.path, await noteText(vault, entry.id))
}

/** Moves files to the trash and says so, with a way to take them back. */
export async function moveToTrash(vault: Vault, entries: Entry[], onError: (message: string) => void) {
  const all = outermost(entries)
  const moved: Entry[] = []
  let failure = ''
  try {
    for (const entry of all) {
      await vault.trash(entry.id)
      moved.push(entry)
    }
  } catch (error) {
    failure = errorMessage(error)
    if (!moved.length) return onError(failure)
  }
  const what = failure
    ? `${moved.length} of ${all.length} items`
    : entries.length > 1
      ? `${entries.length} items`
      : `“${presentation(entries[0]).title}”`
  notify(`Moved ${what} to trash${failure && `. ${failure}`}`, async () => {
    try {
      for (const entry of moved) await vault.restore(entry.id)
    } catch (error) {
      onError(errorMessage(error))
    }
  })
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
    if (source.kind === 'asset') return copyAsset(vault, source, path)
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
