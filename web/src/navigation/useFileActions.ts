import { useMemo, useRef, type RefObject } from 'react'
import type { Entry } from '../api'
import { errorMessage } from '../lib/errors'
import type { Hiding } from '../sync/hidden'
import type { Pins } from '../sync/pins'
import type { Vault } from '../sync/types'
import { copyText } from '../ui/clipboard'
import { notify } from '../ui/Toasts'
import { useStableCallback, useStableCallbacks } from '../ui/useStableCallback'
import { pageAddress } from '../vault/address'
import { availableName } from '../vault/paths'
import { newNote } from '../vault/templates'
import { download, duplicate } from './files'
import type { TreeHandle } from './FileTree'
import { filename, hidingOf, outermost, presentation, type Tree } from './tree'
import type { NavigationProps } from './types'

/** What can be done with files from the tree, its menu and the buttons above it. */
export interface FileActions {
  open: (note: Entry) => void
  create: (kind: 'note' | 'folder', parent?: string, name?: string) => Promise<void>
  /** Starts a new chat anchored to this folder, when AI chats are enabled. */
  newChat?: (folder: Entry) => void
  /** Creates the note at this path that makes its folder a project. */
  makeProject: (path: string) => Promise<void>
  rename: (entry: Entry) => void
  // Asks for the folder. The keyboard alternative to dragging entries.
  move: (entries: Entry[]) => void
  trash: (entries: Entry[]) => Promise<void>
  /** Hides them, or shows them again with the folder that they are hidden with. */
  hide: (entries: Entry[], hide: boolean) => void
  /** Keeps them in the list above the tree, or takes them out of it. */
  pin: (entries: Entry[], pin: boolean) => void
  duplicate: (entry: Entry) => Promise<void>
  download: (entry: Entry) => Promise<void>
  copyPaths: (entries: Entry[]) => Promise<void>
  copyLink: (entry: Entry) => Promise<void>
}

/** The actions stay the same object, so the tree is only drawn again when it changed. */
export function useFileActions({
  vault,
  tree,
  hiding: { choices, choose },
  pins,
  treeRef,
  move,
  onNewChat,
  onOpen,
  onCreated,
  onShowTree,
  onError,
}: {
  vault: Vault
  tree: Tree
  hiding: Pick<Hiding, 'choices' | 'choose'>
  pins: Pick<Pins, 'pin'>
  treeRef: RefObject<TreeHandle | null>
  move: FileActions['move']
  onNewChat?: (folderId: string) => void
} & Pick<NavigationProps, 'onOpen' | 'onCreated' | 'onShowTree' | 'onError'>): FileActions {
  const pendingNames = useRef(new Set<string>())
  const actions = useStableCallbacks<Omit<FileActions, 'newChat'>>({
    open: (note) => onOpen(note.id),
    async create(kind, parent = '', name = 'Untitled') {
      if (kind === 'folder') {
        onShowTree()
        treeRef.current?.newFolder(parent)
        return
      }
      const pending = [...pendingNames.current].map((path) => ({ path }))
      const path = availableName([...vault.entries, ...pending], parent, filename(name, 'note'))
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
        onCreated(await vault.create(path, 'note', ''))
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
    hide(entries, hide) {
      const all = hide
        ? outermost(entries.filter(({ id }) => !tree.hidden.has(id)))
        : [...new Set(entries.map((entry) => tree.hidden.get(entry.id)?.by ?? entry))]
      const before = all.map(({ id }) => [id, choices.get(id)] as const)
      choose(hidingOf(tree, all, hide))
      // A row that only turns pale needs no words.
      if (!hide || tree.showsHidden) return
      const what =
        entries.length > 1 ? `${entries.length} items are` : `“${presentation(entries[0]).title}” is`
      notify(`${what} hidden`, () => choose(before))
    },
    pin(entries, pin) {
      pins.pin(
        entries.map(({ id }) => id),
        pin,
      )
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
  const hasChats = !!onNewChat
  const startChat = useStableCallback((folder: Entry) => onNewChat?.(folder.id))
  return useMemo(
    () => (hasChats ? { ...actions, newChat: startChat } : actions),
    [actions, hasChats, startChat],
  )
}
