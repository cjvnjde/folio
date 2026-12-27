import { ArrowLeft, FilePlus2, FolderPlus, RotateCcw, Search, Settings } from 'lucide-react'
import type { Entry } from '../api'
import { useKeys } from '../ui/commands'
import { home } from '../vault/address'
import { dirname } from '../vault/paths'

/** What is on the screen when there is no page to show, and what to do then. */
export function EmptyPage({
  vaultName,
  asked,
  item,
  reason,
  entries,
  restore,
  reveal,
  create,
  search,
}: {
  vaultName: string
  // The address names a page.
  asked: boolean
  // Its file, which may be in the trash.
  item?: Entry
  // Why it can't be opened.
  reason: string
  entries: Entry[]
  restore: (item: Entry) => void
  // Shows a folder in the tree.
  reveal: (path: string) => void
  create: (kind: 'note' | 'folder') => void
  search: () => void
}) {
  const { shown } = useKeys()
  const parent = item && dirname(item.path)
  const folder = parent && entries.find((e) => e.kind === 'folder' && !e.deleted && e.path === parent)
  return (
    <div className="empty">
      <div>
        <img width={40} height={40} src={home + 'folio.svg'} alt="" />
        <h1>{item?.deleted ? 'In the trash' : asked ? 'Note unavailable' : vaultName}</h1>
        <p>
          {asked
            ? reason || item?.path || 'This note is no longer in the vault.'
            : 'Create a note or open a file to start writing.'}
        </p>
        {item?.deleted && (
          <button onClick={() => restore(item)}>
            <RotateCcw />
            Restore from trash
          </button>
        )}
        {asked && folder && (
          <button onClick={() => reveal(folder.path)}>
            <ArrowLeft />
            Show parent folder
          </button>
        )}
        <button onClick={() => create('note')}>
          <FilePlus2 />
          New note {shown('create') && <kbd>{shown('create')}</kbd>}
        </button>
        <button onClick={() => create('folder')}>
          <FolderPlus />
          New folder
        </button>
        <button onClick={search}>
          <Search />
          Search {shown('search') && <kbd>{shown('search')}</kbd>}
        </button>
      </div>
    </div>
  )
}

/** In place of a chat while there is no assistant. */
export function ChatUnavailable({
  enabled,
  openSettings,
}: {
  /** The owner has the assistant on, so only a provider is missing. */
  enabled: boolean
  openSettings: () => void
}) {
  return (
    <div className="empty">
      <div>
        <h1>Chat unavailable</h1>
        <p>{enabled ? 'Connect an AI provider first.' : 'The assistant is turned off.'}</p>
        <button onClick={openSettings}>
          <Settings />
          Open settings
        </button>
      </div>
    </div>
  )
}
