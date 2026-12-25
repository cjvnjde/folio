import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  Crosshair,
  FilePlus2,
  FolderPlus,
  LogOut,
  MessageSquarePlus,
  PanelLeftClose,
  Search,
  Trash2,
} from 'lucide-react'
import type { Entry } from '../api'
import type { NavigationProps } from './types'
import { FileTree, useTreeVault, type TreeHandle } from './FileTree'
import { Finder } from './Finder'
import { MoveDialog } from './MoveDialog'
import { Recent } from './Recent'
import { SyncButton } from './SyncButton'
import { TrashDialog } from './TrashDialog'
import { organize, type Sort } from './tree'
import { TreeMenu } from './TreeMenu'
import { useFileActions } from './useFileActions'
import { sidebarKey } from './useRecent'
import { demo } from '../lib/demo'
import { readStored, store } from '../lib/storage'
import { keys } from '../ui/shortcuts'
import { useStableCallback } from '../ui/useStableCallback'
import { home } from '../vault/address'
import './navigation.css'

type Dialog = { type: 'move'; entry: Entry } | { type: 'search'; tag?: string } | { type: 'trash' }

/** The sidebar: search, the file tree, the trash, and the dialogs they open. */
export default function Navigation({
  ref,
  session,
  vault,
  recent,
  latest,
  active,
  onOpen,
  onCreated,
  onDropNote,
  onShowTree,
  onSignOut,
  onClose,
  onError,
  onChat,
  onOpenChat,
  chats,
  scheduled,
  footer,
}: NavigationProps) {
  const storageKey = sidebarKey(session)
  const [sort, setSort] = useState<Sort>(() =>
    readStored(storageKey + 'sort') === 'edited' ? 'edited' : 'name',
  )
  const tree = useMemo(
    () => organize(vault.entries, session.assets, sort),
    [vault.entries, session.assets, sort],
  )
  const treeRef = useRef<TreeHandle>(null)
  const [dialog, setDialog] = useState<Dialog>()
  const [notice, setNotice] = useState('')
  const activeEntry = tree.byId.get(active)
  // Release the native modal's focus trap before opening a result.
  const close = useCallback(() => flushSync(() => setDialog(undefined)), [])
  const search = useCallback((tag?: string) => setDialog({ type: 'search', tag }), [])
  const actions = useFileActions({
    vault,
    tree,
    treeRef,
    move: (entry) => setDialog({ type: 'move', entry }),
    onCopied: setNotice,
    onOpen,
    onCreated,
    onShowTree,
    onError,
  })
  const { create } = actions
  const open = useStableCallback(onOpen)
  const dropNote = useStableCallback(onDropNote)
  const showError = useStableCallback(onError)
  const treeVault = useTreeVault(vault)

  useImperativeHandle(ref, () => ({ search, create, reveal: (path) => treeRef.current?.reveal(path) }), [
    search,
    create,
  ])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 2400)
    return () => clearTimeout(timer)
  }, [notice])

  const name = session.vaultName
  const shared = { tree, vault, close }
  return (
    <nav className="fn-nav" aria-label="Vault">
      <header>
        <img className="fn-logo" width="26" height="26" src={home + 'folio.svg'} alt="" />
        <strong title={name}>{name}</strong>
        <button
          className="icon"
          aria-label="Close sidebar"
          title={`Close sidebar (${keys('Mod-.')})`}
          onClick={onClose}
        >
          <PanelLeftClose size={17} />
        </button>
      </header>
      <div className="fn-access">
        <button onClick={() => search()} title={`Search (${keys('Mod-k')})`}>
          <Search size={16} />
          Search<kbd>{keys('Mod-k')}</kbd>
        </button>
        <button onClick={() => create('note')} title={`New note (${keys('Mod-Shift-o')})`}>
          <FilePlus2 size={16} />
          New note<kbd>{keys('Mod-Shift-o')}</kbd>
        </button>
        {onChat && (
          <button onClick={onChat}>
            <MessageSquarePlus size={16} />
            New chat
          </button>
        )}
      </div>
      <Recent
        notes={recent}
        active={active}
        tree={tree}
        vault={treeVault}
        storageKey={storageKey + 'recent'}
        onOpen={open}
      />
      {chats}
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
        <TreeMenu
          sort={sort}
          onSort={(next) => {
            setSort(next)
            store(storageKey + 'sort', next)
          }}
          collapse={() => treeRef.current?.collapse()}
        />
      </div>
      <FileTree
        key={storageKey}
        ref={treeRef}
        tree={tree}
        storageKey={storageKey + 'expanded'}
        vault={treeVault}
        active={active}
        actions={actions}
        onOpen={open}
        onError={showError}
        onDropNote={dropNote}
      />
      <footer>
        {scheduled}
        <button className="fn-bin" onClick={() => setDialog({ type: 'trash' })}>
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
          <SyncButton vault={vault} onError={onError} />
          {!demo && (
            <button className="icon" title="Sign out" aria-label="Sign out" onClick={onSignOut}>
              <LogOut size={17} />
            </button>
          )}
        </div>
      </footer>
      {dialog?.type === 'search' && (
        <Finder
          {...shared}
          recent={latest}
          tag={dialog.tag}
          onOpen={onOpen}
          onFolder={(path) => {
            onShowTree()
            treeRef.current?.reveal(path)
          }}
          onChat={onOpenChat}
          onCreate={(name) => void create('note', '', name)}
        />
      )}
      {dialog?.type === 'trash' && <TrashDialog {...shared} />}
      {dialog?.type === 'move' && (
        <MoveDialog
          {...shared}
          entry={dialog.entry}
          onMoved={(path) => treeRef.current?.reveal(path, false)}
        />
      )}
    </nav>
  )
}
