import { useCallback, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Tabs } from '@base-ui/react/tabs'
import {
  ChevronLeft,
  ChevronRight,
  Folder,
  MessageCircle,
  PanelLeftClose,
  Plus,
  Search,
  Trash2,
} from 'lucide-react'
import type { ChatInfo, ChatKind, Entry } from '../api'
import { ChatList } from '../chats/ChatList'
import { ChatsMenu } from '../chats/ChatsMenu'
import type { NavigationProps } from './types'
import { FileTree, useTreeVault, type TreeHandle } from './FileTree'
import { Finder } from './Finder'
import { MoveDialog } from './MoveDialog'
import { PurposeCard } from './PurposeCard'
import { QuickList } from './QuickList'
import { SyncButton } from './SyncButton'
import { TrashDialog } from './TrashDialog'
import { hasRow, nearestVisibleFolder, organize, placed, withinFolder, withActive, type Sort } from './tree'
import { TreeMenu } from './TreeMenu'
import { useFileActions } from './useFileActions'
import { useTreeScroll } from './useTreeScroll'
import { useAppState } from '../sync/useAppState'
import { useKeys } from '../ui/commands'
import { useSlidingMark } from '../ui/useSlidingMark'
import { useStableCallback } from '../ui/useStableCallback'
import { home } from '../vault/address'
import { label } from '../vault/titles'
import '../ui/segments.css'
import './navigation.css'

type View = 'files' | 'chats'
type Dialog =
  { type: 'move'; entries: Entry[] } | { type: 'search'; tag?: string; query?: string } | { type: 'trash' }

/** The sidebar: search, the files or the chats, the trash, and the dialogs they open. */
export default function Navigation({
  ref,
  session,
  vault,
  aiEnabled = true,
  recent,
  latest,
  active,
  hiding,
  pins,
  onOpen,
  onOpenTab,
  onCreated,
  onDropNote,
  onShowTree,
  onClose,
  onError,
  chats,
  skills,
  scheduled,
  footer,
}: NavigationProps) {
  const [sort, setSort] = useAppState<Sort>('sort', (kept) => (kept === 'edited' ? kept : 'name'))
  const [showsHidden, showHidden] = useAppState('showHidden', (kept) => kept === true)
  const { choices } = hiding
  const base = useMemo(
    () => organize(vault.entries, session.assets, { sort, choices, showsHidden }),
    [vault.entries, session.assets, sort, choices, showsHidden],
  )
  const tree = useMemo(() => withActive(base, active), [base, active])
  const treeRef = useRef<TreeHandle>(null)
  const filesShell = useRef<HTMLDivElement>(null)
  const files = useRef<HTMLDivElement>(null)
  const treeWrap = useRef<HTMLDivElement>(null)
  const [focusRoot, setFocusRoot] = useState<{ id: string; path: string }>({ id: '', path: '' })
  const focused = focusRoot.id ? tree.byId.get(focusRoot.id) : undefined
  const validFocus = focused?.kind === 'folder' && hasRow(tree, focused) ? focused : undefined
  const rootFolder =
    validFocus ??
    (focusRoot.id
      ? nearestVisibleFolder(
          tree,
          vault.entries.find(({ id }) => id === focusRoot.id)?.path ?? focusRoot.path,
        )
      : undefined)
  const rootPath = rootFolder?.path ?? ''
  if (focusRoot.id && (rootFolder?.id ?? '') !== focusRoot.id) {
    setFocusRoot(rootFolder ? { id: rootFolder.id, path: rootFolder.path } : { id: '', path: '' })
  } else if (validFocus && validFocus.path !== focusRoot.path) {
    setFocusRoot({ id: validFocus.id, path: validFocus.path })
  }
  const [chosen, show] = useAppState<View>('sidebar', (kept) => (kept === 'chats' ? kept : 'files'))
  const view = chats ? chosen : 'files'
  const tabs = useRef<HTMLDivElement>(null)
  useSlidingMark(tabs, view)
  const { panToRow, nudge } = useTreeScroll({
    view: files,
    shell: filesShell,
    treeWrap,
    rootKey: rootFolder?.id ?? '',
    shown: view === 'files',
  })
  const [kind, setKind] = useAppState<ChatKind>('chats', (kept) =>
    kept === 'own' || kept === 'folder' || kept === 'note' ? kept : 'all',
  )
  const [dialog, setDialog] = useState<Dialog>()
  const activeEntry = placed(tree, active)
  // Release the native modal's focus trap before opening a result.
  const close = useCallback(() => flushSync(() => setDialog(undefined)), [])
  const showFiles = useStableCallback(() => {
    onShowTree()
    show('files')
  })
  const focusFolder = useStableCallback((folderId: string) => {
    if (!folderId) return setFocusRoot({ id: '', path: '' })
    const entry = tree.byId.get(folderId)
    if (entry?.kind === 'folder' && hasRow(tree, entry)) setFocusRoot({ id: entry.id, path: entry.path })
  })
  const search = useCallback((tag?: string, query?: string) => setDialog({ type: 'search', tag, query }), [])
  const trashDialog = useCallback(() => setDialog({ type: 'trash' }), [])
  const closeDialog = useCallback(() => setDialog(undefined), [])
  const actions = useFileActions({
    vault,
    tree,
    hiding,
    pins,
    treeRef,
    move: (entries) => setDialog({ type: 'move', entries }),
    onFocusFolder: focusFolder,
    onNewChat: chats?.createInFolder,
    onOpen,
    onOpenTab,
    onCreated,
    onShowTree: showFiles,
    onError,
  })
  const { create } = actions
  const createInScope = useCallback(
    (kind: 'note' | 'folder', parent?: string, name?: string) => create(kind, parent ?? rootPath, name),
    [create, rootPath],
  )
  const open = useStableCallback(onOpen)
  const dropNote = useStableCallback(onDropNote)
  const showError = useStableCallback(onError)
  const openChat = useStableCallback((chat: ChatInfo) => chats?.open(chat))
  const removeChat = useStableCallback((chat: ChatInfo) => chats?.remove(chat))
  const treeVault = useTreeVault(vault)

  const reveal = useStableCallback((path: string) => {
    const entry = tree.paths.get(path)
    // Whoever looks for what they hid wants to see it. For the rest, its folder is enough.
    if (entry && !hasRow(tree, entry) && tree.hidden.get(entry.id)?.owner) showHidden(true)
    if (rootPath && !withinFolder(path, rootPath)) setFocusRoot({ id: '', path: '' })
    showFiles()
    if (rootPath && path === rootPath) {
      files.current?.scrollTo?.({ top: 0, left: 0 })
      return
    }
    treeRef.current?.reveal(path)
  })
  useImperativeHandle(
    ref,
    () => ({ search, trash: trashDialog, closeDialog, create: createInScope, reveal }),
    [search, trashDialog, closeDialog, createInScope, reveal],
  )

  const { shown, titled } = useKeys()
  const name = session.vaultName
  const shared = { tree, vault, close }
  const pinnedList = useRef<HTMLDivElement>(null)
  const recentList = useRef<HTMLDivElement>(null)
  const quick = {
    active,
    focusedId: rootFolder?.id,
    tree,
    vault: treeVault,
    pinned: pins.pinned,
    actions,
    onOpen: open,
    onFolder: reveal,
  }
  const deleted = tree.trash.length
  const trash = deleted ? `Trash · ${deleted} ${deleted === 1 ? 'item' : 'items'}` : 'Trash'
  const unreadChats = !!chats && view === 'files' && chats.news.some((chat) => chat !== chats.active)
  const chatsLabel = unreadChats ? 'Chats · New answer' : 'Chats'
  return (
    <nav className="fn-nav" aria-label="Vault">
      <header>
        <img className="fn-logo" width="26" height="26" src={home + 'folio.svg'} alt="" />
        <strong title={name}>{name}</strong>
        <button
          className="icon"
          aria-label="Close sidebar"
          title={titled('Close sidebar', 'sidebar')}
          onClick={onClose}
        >
          <PanelLeftClose size={17} />
        </button>
      </header>
      <button className="fn-search" onClick={() => search()} title={titled('Search', 'search')}>
        <Search size={16} />
        Search{shown('search') && <kbd>{shown('search')}</kbd>}
      </button>
      <Tabs.Root className="fn-views" value={view} onValueChange={show}>
        <div className="fn-tools">
          {chats ? (
            <Tabs.List ref={tabs} className="segments fn-switch" aria-label="Show" activateOnFocus>
              <Tabs.Tab value="files" title="Files" aria-label="Files">
                <Folder size={16} aria-hidden="true" />
                <span className="fn-tab-label">Files</span>
              </Tabs.Tab>
              <Tabs.Tab value="chats" title={chatsLabel} aria-label={chatsLabel}>
                <MessageCircle size={16} aria-hidden="true" />
                <span className="fn-tab-label">Chats</span>
                {unreadChats && <span className="ai-unread" role="img" aria-label="New answer" />}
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
              <ChatsMenu kind={kind} onKind={setKind} />
            </>
          ) : (
            <>
              <button
                className="icon"
                title={titled(rootFolder ? `New note in ${label(rootFolder)}` : 'New note', 'create')}
                aria-label={rootFolder ? `New note in ${label(rootFolder)}` : 'New note'}
                onClick={() => void createInScope('note')}
              >
                <Plus size={18} />
              </button>
              <TreeMenu
                sort={sort}
                onSort={setSort}
                showsHidden={showsHidden}
                showHidden={showHidden}
                newFolder={() => void createInScope('folder')}
                reveal={activeEntry && (() => reveal(activeEntry.path))}
                exitFocus={rootFolder && (() => focusFolder(''))}
                collapse={() => treeRef.current?.collapse()}
              />
            </>
          )}
        </div>
        <Tabs.Panel ref={filesShell} className="fn-view-shell" value="files" keepMounted tabIndex={undefined}>
          <div ref={files} className="fn-view fn-files-view">
            <div className="fn-quick-stick">
              <QuickList
                {...quick}
                box={pinnedList}
                name="Pinned"
                kept="showPinned"
                starts
                entries={pins.list}
                onSort={pins.sort}
              />
              <QuickList
                {...quick}
                box={recentList}
                name="Recent"
                kept="recent"
                starts={false}
                entries={recent}
              />
            </div>
            <FileTree
              ref={treeRef}
              tree={tree}
              rootFolder={rootFolder}
              vaultName={name}
              shown={view === 'files'}
              vault={treeVault}
              pinned={pins.pinned}
              pinnedList={pinnedList}
              treeWrap={treeWrap}
              active={active}
              actions={actions}
              onFocusFolder={focusFolder}
              panToRow={panToRow}
              onOpen={open}
              onError={showError}
              onDropNote={dropNote}
            />
          </div>
          <div className="fn-edge fn-edge-left" aria-hidden="true" />
          <div className="fn-edge fn-edge-right" aria-hidden="true" />
          <button
            type="button"
            className="icon fn-nudge fn-nudge-left"
            aria-label="Scroll tree left"
            title="Scroll left"
            tabIndex={-1}
            onClick={() => nudge(-1)}
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            className="icon fn-nudge fn-nudge-right"
            aria-label="Scroll tree right"
            title="Scroll right"
            tabIndex={-1}
            onClick={() => nudge(1)}
          >
            <ChevronRight size={14} />
          </button>
          <PurposeCard rows={files} tree={tree} read={vault.read} />
        </Tabs.Panel>
        {chats && (
          <Tabs.Panel className="fn-view" value="chats" keepMounted tabIndex={undefined}>
            <ChatList
              kind={kind}
              shown={view === 'chats'}
              online={vault.online && !vault.expired}
              watch={vault.watch}
              notes={tree.byId}
              paths={tree.paths}
              projects={tree.projects}
              vault={treeVault}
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
        <SyncButton vault={vault} onError={onError} />
        <div className="fn-bottom">
          {footer}
          {skills}
          {scheduled}
          <button
            className="icon"
            title={trash}
            aria-label={trash}
            onClick={() => setDialog({ type: 'trash' })}
          >
            <Trash2 size={17} />
          </button>
        </div>
      </footer>
      {dialog?.type === 'search' && (
        <Finder
          {...shared}
          aiEnabled={aiEnabled}
          recent={latest}
          priority={view}
          activeChat={chats?.active}
          tag={dialog.tag}
          query={dialog.query}
          onOpen={(id, anchor, _, ...words) => onOpen(id, anchor, true, ...words)}
          onFolder={reveal}
          onChat={chats?.open}
          onCreate={(name) => void create('note', '', name)}
        />
      )}
      {dialog?.type === 'trash' && <TrashDialog {...shared} />}
      {dialog?.type === 'move' && (
        <MoveDialog {...shared} entries={dialog.entries} onMoved={(path) => treeRef.current?.reveal(path)} />
      )}
    </nav>
  )
}
