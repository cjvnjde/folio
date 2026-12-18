import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { KeyboardEvent } from 'react'
import {
  ChevronsDownUp,
  Cloud,
  CloudAlert,
  CloudOff,
  Copy,
  Crosshair,
  Download,
  FilePlus2,
  Files,
  FolderInput,
  FolderPlus,
  Link,
  PanelLeftClose,
  Pencil,
  RefreshCw,
  Search,
  Settings,
  Trash2,
  Upload,
} from 'lucide-react'
import type { Entry, NavigationHandle, NavigationProps } from '../types'
import { Dialog, Finder, Operation, Trash } from './Dialogs'
import type { OperationDialog } from './Dialogs'
import FileTree from './FileTree'
import type { TreeHandle } from './FileTree'
import { download, duplicate, label, message, organize } from './files'
import './navigation.css'
import { flushSync } from 'react-dom'

type Panel =
  | OperationDialog
  | { type: 'quick' | 'search' | 'bin' }
  | { type: 'menu'; entry: Entry; x: number; y: number }
const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'

function menuKeys(event: KeyboardEvent<HTMLDivElement>) {
  const items = event.currentTarget.querySelectorAll<HTMLElement>('[role=menuitem]')
  const index = Array.prototype.indexOf.call(items, document.activeElement)
  let next: number
  switch (event.key) {
    case 'ArrowDown':
      next = (index + 1) % items.length
      break
    case 'ArrowUp':
      next = (index - 1 + items.length) % items.length
      break
    case 'Home':
      next = 0
      break
    case 'End':
      next = items.length - 1
      break
    default:
      return
  }
  event.preventDefault()
  items[next].focus()
}

const Navigation = forwardRef<NavigationHandle, NavigationProps>(function Navigation(
  { session, vault, active, onOpen, onSettings, onClose, onError, footer },
  ref,
) {
  const tree = useMemo(() => organize(vault.entries), [vault.entries])
  const treeRef = useRef<TreeHandle>(null)
  const picker = useRef<HTMLInputElement>(null)
  const uploadFolder = useRef('')
  const [panel, setPanel] = useState<Panel>()
  const [notice, setNotice] = useState('')
  const storageKey = `folio:${session.vaultId}:${session.ownerId}:${session.deviceId}:expanded`
  const activeEntry = tree.byId.get(active)
  const actionsFor = panel?.type === 'menu' ? tree.byId.get(panel.entry.id) : undefined
  // Release the native modal's focus trap before opening a file or the OS picker.
  const close = useCallback(() => flushSync(() => setPanel(undefined)), [])
  const quick = useCallback(() => setPanel({ type: 'quick' }), [])
  const search = useCallback(() => setPanel({ type: 'search' }), [])
  const menu = useCallback(
    (entry: Entry, x: number, y: number) => setPanel({ type: 'menu', entry, x, y }),
    [],
  )
  const trash = useCallback((entry: Entry) => setPanel({ type: 'trash', entry }), [])
  const create = useCallback((kind: 'note' | 'folder', parent = '') => {
    setPanel({ type: 'new', kind, parent })
  }, [])
  const rename = useCallback((entry: Entry) => setPanel({ type: 'rename', entry }), [])
  const upload = useCallback(
    async (files: File[], folder: string) => {
      if (!files.length) return
      for (const file of files) {
        try {
          const entry = await vault.upload(file, folder)
          treeRef.current?.reveal(entry.path, false)
        } catch (error) {
          onError(`${file.name}: ${message(error)}`)
        }
      }
    },
    [vault.upload, onError],
  )

  useImperativeHandle(
    ref,
    () => ({
      quick,
      search,
      rename,
      create,
      reveal(path) {
        treeRef.current?.reveal(path)
      },
      collapse() {
        treeRef.current?.collapse()
      },
    }),
    [quick, search, rename, create],
  )

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 2400)
    return () => clearTimeout(timer)
  }, [notice])

  function pick(folder: string) {
    close()
    uploadFolder.current = folder
    picker.current!.click()
  }
  async function copyLink(entry: Entry) {
    close()
    try {
      await navigator.clipboard.writeText(
        new URL(`/n/${encodeURIComponent(entry.id)}`, location.origin).href,
      )
      setNotice('Link copied')
    } catch {
      onError('Could not copy the link. Allow clipboard access and try again.')
    }
  }
  async function copy(entry: Entry) {
    close()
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
  const SyncIcon =
    vault.expired || vault.error
      ? CloudAlert
      : !vault.online
        ? CloudOff
        : vault.status === 'Syncing'
          ? RefreshCw
          : Cloud
  const name = session.vaultName
  const shared = { tree, vault, close }
  return (
    <nav className="fn-nav" aria-label="Vault">
      <header>
        <svg className="fn-logo" width="26" height="26" viewBox="0 0 28 28" aria-hidden="true">
          <path d="M2 15 14 9l12 6v5L14 26 2 20z" fill="#4436a7" />
          <path d="m2 14 12-6 12 6-12 6z" fill="#c2bdff" />
          <path d="m2 8 12-6 12 6v4l-12 6-12-6z" fill="#6354db" />
          <path d="m2 8 12-6 12 6-12 6z" fill="#928aff" />
          <path d="m8 8 6-3 6 3-6 3z" fill="#f5f4ff" />
        </svg>
        <strong title={name}>{name}</strong>
        <button className="icon" aria-label="Close sidebar" title="Close sidebar" onClick={onClose}>
          <PanelLeftClose size={17} />
        </button>
      </header>
      <div className="fn-access">
        <button onClick={search} title={`Search vault (${mod}+Shift+F)`}>
          <Search size={16} />
          Search vault<kbd>{mod} ⇧ F</kbd>
        </button>
        <button onClick={quick} title={`Quick open (${mod}+O)`}>
          <Files size={16} />
          Quick open<kbd>{mod} O</kbd>
        </button>
      </div>
      <div className="fn-tools" role="group" aria-label="File tools">
        <h2>Files</h2>
        <button className="icon" title="New note" aria-label="New note" onClick={() => create('note')}>
          <FilePlus2 size={16} />
        </button>
        <button
          className="icon"
          title="New folder"
          aria-label="New folder"
          onClick={() => create('folder')}
        >
          <FolderPlus size={16} />
        </button>
        <button className="icon" title="Upload files" aria-label="Upload files" onClick={() => pick('')}>
          <Upload size={15} />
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
      <input
        hidden
        multiple
        type="file"
        ref={picker}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          void upload(files, uploadFolder.current)
        }}
      />
      {!tree.byId.size && (
        <p className="fn-tree-empty">{vault.loading ? 'Loading files…' : 'No files yet'}</p>
      )}
      <FileTree
        key={storageKey}
        ref={treeRef}
        tree={tree}
        storageKey={storageKey}
        move={vault.move}
        active={active}
        menu={menu}
        trash={trash}
        onOpen={onOpen}
        onError={onError}
        upload={upload}
      />
      <footer>
        {footer}
        <button className="fn-bin" onClick={() => setPanel({ type: 'bin' })}>
          <Trash2 size={16} />
          Trash{tree.trash.length > 0 && <small>{tree.trash.length}</small>}
        </button>
        <div className="fn-bottom">
          <button
            className="fn-status"
            onClick={() => void sync()}
            title={vault.error || 'Save and sync now'}
          >
            <SyncIcon size={16} />
            <span role="status">{notice || vault.status}</span>
          </button>
          <button className="icon" title="Settings" aria-label="Settings" onClick={onSettings}>
            <Settings size={17} />
          </button>
        </div>
      </footer>
      {panel?.type === 'menu' && actionsFor && (
        <Dialog title={`Actions for ${label(actionsFor)}`} close={close} anchor={panel}>
          <div role="menu" aria-label={label(actionsFor)} className="fn-menu" onKeyDown={menuKeys}>
            <small title={actionsFor.path}>{label(actionsFor)}</small>
            {actionsFor.kind === 'folder' && (
              <>
                <button role="menuitem" onClick={() => create('note', actionsFor.path)}>
                  <FilePlus2 size={16} />
                  New note
                </button>
                <button role="menuitem" onClick={() => create('folder', actionsFor.path)}>
                  <FolderPlus size={16} />
                  New folder
                </button>
                <button role="menuitem" onClick={() => pick(actionsFor.path)}>
                  <Upload size={16} />
                  Upload files
                </button>
                <hr />
              </>
            )}
            <button
              role="menuitem"
              onClick={() => {
                close()
                if (!treeRef.current?.rename(actionsFor)) rename(actionsFor)
              }}
            >
              <Pencil size={16} />
              Rename<kbd>F2</kbd>
            </button>
            <button role="menuitem" onClick={() => setPanel({ type: 'move', entry: actionsFor })}>
              <FolderInput size={16} />
              Move to…
            </button>
            <button role="menuitem" onClick={() => void copy(actionsFor)}>
              <Copy size={16} />
              Duplicate
            </button>
            {actionsFor.kind !== 'folder' && (
              <>
                <button role="menuitem" onClick={() => void copyLink(actionsFor)}>
                  <Link size={16} />
                  Copy link
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    close()
                    void download(vault, actionsFor).catch((error) => onError(message(error)))
                  }}
                >
                  <Download size={16} />
                  Download original
                </button>
              </>
            )}
            <hr />
            <button className="fn-delete" role="menuitem" onClick={() => trash(actionsFor)}>
              <Trash2 size={16} />
              Move to trash
            </button>
          </div>
        </Dialog>
      )}
      {(panel?.type === 'quick' || panel?.type === 'search') && (
        <Finder {...shared} key={panel.type} quick={panel.type === 'quick'} onOpen={onOpen} />
      )}
      {panel?.type === 'bin' && <Trash {...shared} />}
      {(panel?.type === 'new' ||
        panel?.type === 'rename' ||
        panel?.type === 'move' ||
        panel?.type === 'trash') && (
        <Operation
          {...shared}
          key={panel.type}
          action={panel}
          completed={(entry) => {
            treeRef.current?.reveal(entry.path, false)
            if (panel.type === 'new' && entry.kind === 'note') onOpen(entry.id)
          }}
        />
      )}
    </nav>
  )
})

export default Navigation
