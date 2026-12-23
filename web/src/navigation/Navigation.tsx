import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  ChevronsDownUp,
  Cloud,
  CloudAlert,
  CloudOff,
  Crosshair,
  FilePlus2,
  FolderPlus,
  LogOut,
  PanelLeftClose,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react'
import type { NavigationHandle, NavigationProps } from './types'
import { Finder, Operation, Trash } from './Dialogs'
import type { OperationDialog } from './Dialogs'
import FileTree, { useTreeVault } from './FileTree'
import type { TreeHandle } from './FileTree'
import { organize } from './files'
import { useFileActions } from './useFileActions'
import { errorMessage } from '../lib/errors'
import { keys } from '../ui/shortcuts'
import { useStableCallback } from '../ui/useStableCallback'
import './navigation.css'

type Panel = OperationDialog | { type: 'search'; tag?: string } | { type: 'bin' }

const Navigation = forwardRef<NavigationHandle, NavigationProps>(function Navigation(
  { session, vault, active, onOpen, onCreated, onDropNote, onShowTree, onSignOut, onClose, onError, footer },
  ref,
) {
  const tree = useMemo(() => organize(vault.entries, session.assets), [vault.entries, session.assets])
  const treeRef = useRef<TreeHandle>(null)
  const [panel, setPanel] = useState<Panel>()
  const [notice, setNotice] = useState('')
  const storageKey = `folio:${session.vaultId}:${session.ownerId}:${session.deviceId}:expanded`
  const activeEntry = tree.byId.get(active)
  // Release the native modal's focus trap before opening a result.
  const close = useCallback(() => flushSync(() => setPanel(undefined)), [])
  const search = useCallback((tag?: string) => setPanel({ type: 'search', tag }), [])
  const actions = useFileActions({
    vault,
    tree,
    treeRef,
    move: (entry) => setPanel({ type: 'move', entry }),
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

  async function sync() {
    try {
      await vault.flush()
      await vault.sync()
    } catch (error) {
      onError(errorMessage(error))
    }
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
        vault={treeVault}
        active={active}
        actions={actions}
        onOpen={open}
        onError={showError}
        onDropNote={dropNote}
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
