import { useRef, type RefObject } from 'react'
import type { Entry } from '../api'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { copyText } from '../ui/clipboard'
import { notify } from '../ui/Toasts'
import { useStableCallbacks } from '../ui/useStableCallback'
import { pageAddress } from '../vault/address'
import { join } from '../vault/paths'
import { newNote } from '../vault/templates'
import { download, duplicate } from './files'
import type { TreeHandle } from './FileTree'
import { filename, outermost, presentation, type Tree } from './tree'
import type { NavigationProps } from './types'

/** What can be done with files from the tree, its menu and the buttons above it. */
export interface FileActions {
  create: (kind: 'note' | 'folder', parent?: string, name?: string) => Promise<void>
  /** Creates the note at this path that makes its folder a project. */
  makeProject: (path: string) => Promise<void>
  rename: (entry: Entry) => void
  // Asks for the folder. The keyboard alternative to dragging entries.
  move: (entries: Entry[]) => void
  trash: (entries: Entry[]) => Promise<void>
  duplicate: (entry: Entry) => Promise<void>
  download: (entry: Entry) => Promise<void>
  copyPaths: (entries: Entry[]) => Promise<void>
  copyLink: (entry: Entry) => Promise<void>
}

/** The actions stay the same object, so the tree is only drawn again when it changed. */
export function useFileActions({
  vault,
  tree,
  treeRef,
  move,
  onOpen,
  onCreated,
  onShowTree,
  onError,
}: {
  vault: Vault
  tree: Tree
  treeRef: RefObject<TreeHandle | null>
  move: FileActions['move']
} & Pick<NavigationProps, 'onOpen' | 'onCreated' | 'onShowTree' | 'onError'>): FileActions {
  const pendingNames = useRef(new Set<string>())
  return useStableCallbacks<FileActions>({
    async create(kind, parent = '', name = 'Untitled') {
      if (kind === 'folder') {
        onShowTree()
        treeRef.current?.newFolder(parent)
        return
      }
      const base = join(parent, filename(name, 'note')).slice(0, -3)
      let path = `${base}.md`
      for (let i = 2; tree.paths.has(path) || pendingNames.current.has(path); i++) {
        path = `${base} (${i}).md`
      }
      pendingNames.current.add(path)
      try {
        const text = await newNote(path, '', vault.entries, vault.read)
        const entry = await vault.create(path, 'note', text)
        treeRef.current?.reveal(entry.path, false)
        onCreated(entry)
      } catch (error) {
        onError(errorMessage(error))
      } finally {
        pendingNames.current.delete(path)
      }
    },
    async makeProject(path) {
      try {
        const entry = await vault.create(path, 'note', '')
        treeRef.current?.reveal(entry.path, false)
        onCreated(entry)
      } catch (error) {
        onError(errorMessage(error))
      }
    },
    rename(entry) {
      onShowTree()
      treeRef.current?.rename(entry)
    },
    move,
    async trash(entries) {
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
    },
    async duplicate(entry) {
      try {
        const created = await duplicate(vault, tree, entry)
        treeRef.current?.reveal(created.path, false)
        if (created.kind === 'note') onOpen(created.id)
      } catch (error) {
        onError(errorMessage(error))
      }
    },
    async download(entry) {
      try {
        await download(vault, entry)
      } catch (error) {
        onError(errorMessage(error))
      }
    },
    async copyPaths(entries) {
      const paths = entries.map((entry) => entry.path).join('\n')
      await copyText(paths, onError, entries.length > 1 ? 'Paths copied' : 'Path copied')
    },
    async copyLink(entry) {
      const { href } = new URL(pageAddress(entry, vault.entries), location.origin)
      await copyText(href, onError, 'Link copied')
    },
  })
}
