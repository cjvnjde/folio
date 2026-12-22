import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { ContextMenu } from '@base-ui/react/context-menu'
import { flushSync } from 'react-dom'
import {
  ChevronsDownUp,
  ClipboardCopy,
  Cloud,
  CloudAlert,
  CloudOff,
  Copy,
  Crosshair,
  Download,
  FilePlus2,
  FolderPlus,
  Link,
  LogOut,
  PanelLeftClose,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react'
import { pageAddress } from '../address'
import { notify } from '../Toasts'
import type { Entry, NavigationHandle, NavigationProps } from '../types'
import { Finder, Operation, Trash } from './Dialogs'
import type { OperationDialog } from './Dialogs'
import FileTree from './FileTree'
import type { TreeHandle } from './FileTree'
import { download, duplicate, join, message, organize, outermost, presentation } from './files'
import { keys } from '../shortcuts'
import { newNote } from '../templates'
import './navigation.css'

type Panel = OperationDialog | { type: 'search'; tag?: string } | { type: 'bin' }

const Navigation = forwardRef<NavigationHandle, NavigationProps>(function Navigation(
  { session, vault, active, onOpen, onCreated, onDropNote, onShowTree, onSignOut, onClose, onError, footer },
  ref,
) {
  const tree = useMemo(() => organize(vault.entries, session.assets), [vault.entries, session.assets])
  const treeRef = useRef<TreeHandle>(null)
  const pendingNames = useRef(new Set<string>())
  const [panel, setPanel] = useState<Panel>()
  const [notice, setNotice] = useState('')
  const storageKey = `folio:${session.vaultId}:${session.ownerId}:${session.deviceId}:expanded`
  const activeEntry = tree.byId.get(active)
  // Release the native modal's focus trap before opening a result.
  const close = useCallback(() => flushSync(() => setPanel(undefined)), [])
  const search = useCallback((tag?: string) => setPanel({ type: 'search', tag }), [])
  const trash = useCallback(
    async (entries: Entry[]) => {
      const moved: Entry[] = []
      try {
        for (const entry of outermost(entries)) {
          await vault.trash(entry.id)
          moved.push(entry)
        }
      } catch (error) {
        return onError(message(error))
      }
      const what = entries.length > 1 ? `${entries.length} items` : `“${presentation(entries[0]).title}”`
      notify(`Moved ${what} to trash`, async () => {
        try {
          for (const entry of moved) await vault.restore(entry.id)
        } catch (error) {
          onError(message(error))
        }
      })
    },
    [vault.trash, vault.restore, onError],
  )
  const rename = useCallback(
    (entry: Entry) => {
      onShowTree()
      treeRef.current?.rename(entry)
    },
    [onShowTree],
  )
  const create = useCallback(
    async (kind: 'note' | 'folder', parent = '') => {
      if (kind === 'folder') {
        onShowTree()
        treeRef.current?.newFolder(parent)
        return
      }
      const base = join(parent, 'Untitled')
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
        onError(message(error))
      } finally {
        pendingNames.current.delete(path)
      }
    },
    [tree, vault.entries, vault.create, vault.read, onShowTree, onCreated, onError],
  )

  useImperativeHandle(ref, () => ({
    search,
    rename,
    create,
    copy,
    copyLink,
    trash,
    reveal(path) {
      treeRef.current?.reveal(path)
    },
    collapse() {
      treeRef.current?.collapse()
    },
  }))

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 2400)
    return () => clearTimeout(timer)
  }, [notice])

  async function copyPaths(entries: Entry[]) {
    try {
      await navigator.clipboard.writeText(entries.map((entry) => entry.path).join('\n'))
      setNotice(entries.length > 1 ? 'Paths copied' : 'Path copied')
    } catch {
      onError('Could not copy the path. Allow clipboard access and try again.')
    }
  }
  async function copyLink(entry: Entry) {
    try {
      await navigator.clipboard.writeText(new URL(pageAddress(entry, vault.entries), location.origin).href)
      setNotice('Link copied')
    } catch {
      onError('Could not copy the link. Allow clipboard access and try again.')
    }
  }
  async function copy(entry: Entry) {
    try {
      const created = await duplicate(vault, tree, entry)
      treeRef.current?.reveal(created.path, false)
      if (created.kind === 'note') onOpen(created.id)
    } catch (error) {
      onError(message(error))
    }
  }
  async function sync() {
    try {
      await vault.flush()
      await vault.sync()
    } catch (error) {
      onError(message(error))
    }
  }
  function menu(entries: Entry[]) {
    if (entries.length > 1)
      return (
        <>
          <ContextMenu.Item onClick={() => copyPaths(entries)}>
            <ClipboardCopy size={16} /> Copy paths
          </ContextMenu.Item>
          <ContextMenu.Separator />
          <ContextMenu.Item className="danger" onClick={() => trash(entries)}>
            <Trash2 size={16} /> Move {entries.length} items to trash
          </ContextMenu.Item>
        </>
      )
    const [entry] = entries
    return (
      <>
        {entry.kind === 'folder' && (
          <>
            <ContextMenu.Item onClick={() => create('note', entry.path)}>
              <FilePlus2 size={16} /> New note
            </ContextMenu.Item>
            <ContextMenu.Item onClick={() => create('folder', entry.path)}>
              <FolderPlus size={16} /> New folder
            </ContextMenu.Item>
            <ContextMenu.Separator />
          </>
        )}
        {/* Drag an item to move it. */}
        <ContextMenu.Item onClick={() => rename(entry)}>
          <Pencil size={16} /> Rename<kbd>F2</kbd>
        </ContextMenu.Item>
        <ContextMenu.Item onClick={() => copy(entry)}>
          <Copy size={16} /> Duplicate
        </ContextMenu.Item>
        <ContextMenu.Item onClick={() => copyPaths([entry])}>
          <ClipboardCopy size={16} /> Copy path
        </ContextMenu.Item>
        {entry.kind === 'note' && (
          <>
            <ContextMenu.Item onClick={() => copyLink(entry)}>
              <Link size={16} /> Copy link
            </ContextMenu.Item>
            <ContextMenu.Item
              onClick={() => download(vault, entry).catch((error) => onError(message(error)))}
            >
              <Download size={16} /> Download Markdown
            </ContextMenu.Item>
          </>
        )}
        <ContextMenu.Separator />
        <ContextMenu.Item className="danger" onClick={() => trash([entry])}>
          <Trash2 size={16} /> Move to trash
        </ContextMenu.Item>
      </>
    )
  }
  // Online edits sync within moments, so only count changes that have to wait.
  const waiting = vault.expired || vault.error || !vault.online ? vault.pending : 0
  const SyncIcon =
    vault.expired || vault.error
      ? CloudAlert
      : !vault.online
        ? CloudOff
        : vault.status === 'Syncing' && vault.pending
          ? RefreshCw
          : Cloud
  const name = session.vaultName
  const shared = { tree, vault, close }
  return (
    <nav className="fn-nav" aria-label="Vault">
      <header>
        <img className="fn-logo" width="26" height="26" src="/folio.svg" alt="" />
        <strong title={name}>{name}</strong>
        <button className="icon" aria-label="Close sidebar" title="Close sidebar" onClick={onClose}>
          <PanelLeftClose size={17} />
        </button>
      </header>
      <div className="fn-access">
        <button onClick={() => search()} title={`Search vault (${keys('Mod-k')})`}>
          <Search size={16} />
          Search vault<kbd>{keys('Mod-k')}</kbd>
        </button>
        <button onClick={() => create('note')}>
          <FilePlus2 size={16} />
          New note
        </button>
      </div>
      <div className="fn-tools" role="group" aria-label="File tools">
        <h2>Files</h2>
        <button className="icon" title="New folder" aria-label="New folder" onClick={() => create('folder')}>
          <FolderPlus size={16} />
        </button>
        {activeEntry && (
          <button
            className="icon"
            title="Reveal active file"
            aria-label="Reveal active file"
            onClick={() => treeRef.current?.reveal(activeEntry.path)}
          >
            <Crosshair size={15} />
          </button>
        )}
        <button
          className="icon"
          title="Collapse all"
          aria-label="Collapse all"
          onClick={() => treeRef.current?.collapse()}
        >
          <ChevronsDownUp size={16} />
        </button>
      </div>
      <FileTree
        key={storageKey}
        ref={treeRef}
        tree={tree}
        storageKey={storageKey}
        vault={vault}
        active={active}
        menu={menu}
        trash={trash}
        move={(entry) => setPanel({ type: 'move', entry })}
        onOpen={onOpen}
        onError={onError}
        newNote={(parent) => create('note', parent)}
        onDropNote={onDropNote}
      />
      <footer>
        <button className="fn-bin" onClick={() => setPanel({ type: 'bin' })}>
          <Trash2 size={16} />
          Trash{tree.trash.length > 0 && <small>{tree.trash.length}</small>}
        </button>
        {notice && (
          <div className="fn-status" role="status">
            {notice}
          </div>
        )}
        <div className="fn-bottom">
          {footer}
          <button
            onClick={() => void sync()}
            title={vault.error || `${vault.status} · Save and sync now`}
            aria-label="Save and sync now"
            aria-description={vault.status}
            className={vault.pending ? 'icon fn-pending' : 'icon'}
          >
            <SyncIcon size={16} />
            {waiting > 0 && (
              <span className="fn-badge" aria-hidden="true">
                {waiting > 99 ? '99+' : waiting}
              </span>
            )}
          </button>
          <button className="icon" title="Sign out" aria-label="Sign out" onClick={onSignOut}>
            <LogOut size={17} />
          </button>
        </div>
      </footer>
      {panel?.type === 'search' && (
        <Finder
          {...shared}
          tag={panel.tag}
          onOpen={onOpen}
          onFolder={(path) => {
            onShowTree()
            treeRef.current?.reveal(path)
          }}
        />
      )}
      {panel?.type === 'bin' && <Trash {...shared} />}
      {panel?.type === 'move' && (
        <Operation
          {...shared}
          key={panel.type}
          action={panel}
          completed={(path) => treeRef.current?.reveal(path, false)}
        />
      )}
    </nav>
  )
})

export default Navigation
