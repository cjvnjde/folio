import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Tabs } from '@base-ui/react/tabs'
import { LogOut, PanelLeftClose, Plus, Search, Trash2 } from 'lucide-react'
import type { ChatInfo, ChatKind, Entry } from '../api'
import { ChatList } from '../chats/ChatList'
import { ChatsMenu } from '../chats/ChatsMenu'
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

type View = 'files' | 'chats'
type Dialog = { type: 'move'; entry: Entry } | { type: 'search'; tag?: string } | { type: 'trash' }

/** The sidebar: search, the files or the chats, the trash, and the dialogs they open. */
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
  const [chosen, setView] = useState<View>(() =>
    readStored(storageKey + 'view') === 'chats' ? 'chats' : 'files',
  )
  const view = chats ? chosen : 'files'
  function show(next: View) {
    setView(next)
    store(storageKey + 'view', next === 'chats' ? next : null)
  }
  const [kind, setKind] = useState<ChatKind>(() => {
    const stored = readStored(storageKey + 'chats-kind')
    return stored === 'own' || stored === 'note' ? stored : 'all'
  })
  const [dialog, setDialog] = useState<Dialog>()
  const [notice, setNotice] = useState('')
  const activeEntry = tree.byId.get(active)
  // Release the native modal's focus trap before opening a result.
  const close = useCallback(() => flushSync(() => setDialog(undefined)), [])
  const showFiles = useStableCallback(() => {
    onShowTree()
    show('files')
  })
  const search = useCallback((tag?: string) => setDialog({ type: 'search', tag }), [])
  const actions = useFileActions({
    vault,
    tree,
    treeRef,
    move: (entry) => setDialog({ type: 'move', entry }),
    onCopied: setNotice,
    onOpen,
    onCreated,
    onShowTree: showFiles,
    onError,
  })
  const { create } = actions
  const open = useStableCallback(onOpen)
  const dropNote = useStableCallback(onDropNote)
  const showError = useStableCallback(onError)
  const openChat = useStableCallback((chat: ChatInfo) => chats?.open(chat))
  const removeChat = useStableCallback((chat: ChatInfo) => chats?.remove(chat))
  const treeVault = useTreeVault(vault)

  const reveal = useCallback(
    (path: string) => {
      showFiles()
      treeRef.current?.reveal(path)
    },
    [showFiles],
  )
  useImperativeHandle(ref, () => ({ search, create, reveal }), [search, create, reveal])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 2400)
    return () => clearTimeout(timer)
  }, [notice])

  const name = session.vaultName
  const shared = { tree, vault, close }
  const deleted = tree.trash.length
  const trash = deleted ? `Trash · ${deleted} ${deleted === 1 ? 'item' : 'items'}` : 'Trash'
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
      <button className="fn-search" onClick={() => search()} title={`Search (${keys('Mod-k')})`}>
        <Search size={16} />
        Search<kbd>{keys('Mod-k')}</kbd>
      </button>
      <Tabs.Root className="fn-views" value={view} onValueChange={show}>
        <div className="fn-tools">
          {chats ? (
            <Tabs.List className="fn-switch" aria-label="Show" activateOnFocus>
              <Tabs.Tab value="files">Files</Tabs.Tab>
              <Tabs.Tab value="chats">
                Chats
                {view === 'files' && chats.news.length > 0 && (
                  <span className="ai-unread" role="img" aria-label="New answer" />
                )}
              </Tabs.Tab>
            </Tabs.List>
          ) : (
            <h2>Files</h2>
          )}
          {chats && view === 'chats' ? (
            <>
              <button className="icon" title="New chat" aria-label="New chat" onClick={chats.create}>
                <Plus size={18} />
              </button>
              <ChatsMenu
                kind={kind}
                onKind={(next) => {
                  setKind(next)
                  store(storageKey + 'chats-kind', next === 'all' ? null : next)
                }}
              />
            </>
          ) : (
            <>
              <button
                className="icon"
                title={`New note (${keys('Mod-Shift-o')})`}
                aria-label="New note"
                onClick={() => create('note')}
              >
                <Plus size={18} />
              </button>
              <TreeMenu
                sort={sort}
                onSort={(next) => {
                  setSort(next)
                  store(storageKey + 'sort', next)
                }}
                newFolder={() => void create('folder')}
                reveal={activeEntry && (() => reveal(activeEntry.path))}
                collapse={() => treeRef.current?.collapse()}
              />
            </>
          )}
        </div>
        <Tabs.Panel className="fn-view" value="files" keepMounted tabIndex={undefined}>
          <Recent
            notes={recent}
            active={active}
            tree={tree}
            vault={treeVault}
            storageKey={storageKey + 'recent'}
            onOpen={open}
          />
          <FileTree
            key={storageKey}
            ref={treeRef}
            tree={tree}
            shown={view === 'files'}
            storageKey={storageKey + 'expanded'}
            vault={treeVault}
            active={active}
            actions={actions}
            onOpen={open}
            onError={showError}
            onDropNote={dropNote}
          />
        </Tabs.Panel>
        {chats && (
          <Tabs.Panel className="fn-view" value="chats" keepMounted tabIndex={undefined}>
            <ChatList
              kind={kind}
              shown={view === 'chats'}
              online={vault.online && !vault.expired}
              watch={vault.watch}
              tree={tree}
              active={chats.active}
              news={chats.news}
              open={openChat}
              remove={removeChat}
              onError={showError}
            />
          </Tabs.Panel>
        )}
      </Tabs.Root>
      <footer>
        {notice && (
          <div className="fn-status" role="status">
            {notice}
          </div>
        )}
        <div className="fn-bottom">
          {footer}
          {scheduled}
          <button
            className="icon"
            title={trash}
            aria-label={trash}
            onClick={() => setDialog({ type: 'trash' })}
          >
            <Trash2 size={17} />
          </button>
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
          onFolder={reveal}
          onChat={chats?.open}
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
