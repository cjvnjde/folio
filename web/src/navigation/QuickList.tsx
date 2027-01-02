import {
  memo,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { Collapsible } from '@base-ui/react/collapsible'
import type { ContextMenu } from '@base-ui/react/context-menu'
import { ChevronRight, PinOff } from 'lucide-react'
import type { Entry } from '../api'
import { pageImage } from '../icons/pageIcons'
import type { Vault } from '../sync/types'
import { useAppState } from '../sync/useAppState'
import { menuKey } from '../ui/menuKey'
import { RowMenu } from '../ui/RowMenu'
import { useNextRow } from '../ui/useNextRow'
import { dirname } from '../vault/paths'
import { standalone } from '../vault/projects'
import { label } from '../vault/titles'
import { EntryMenu } from './EntryMenu'
import { NameInput } from './NameInput'
import { useHeldPurpose } from './PurposeCard'
import { SortableRow, SortableRows, type RowProps } from './sortableRows'
import { presentation, type Tree } from './tree'
import type { FileActions } from './useFileActions'
import { useListMotion } from './useListMotion'

/** Where one row more or less goes with the keys for it. */
const steps: Record<string, number> = { ArrowUp: -1, ArrowDown: 1 }

/** A few files or folders above the tree, such as the recent notes. A click on the name folds it. */
export const QuickList = memo(function QuickList({
  box,
  name,
  kept,
  starts,
  entries,
  active,
  focusedId,
  tree,
  vault,
  pinned,
  actions,
  onOpen,
  onFolder,
  onSort,
}: {
  /** Around the whole list, also while it has nothing to show. */
  box: RefObject<HTMLDivElement | null>
  name: string
  /** What the app remembers under this key is whether it is open. */
  kept: string
  /** Whether it is open until the owner folds or opens it. */
  starts: boolean
  /** Without any, the list is not there at all. */
  entries: Entry[]
  active: string
  focusedId?: string
  tree: Tree
  vault: Pick<Vault, 'online' | 'assetURL' | 'read' | 'move'>
  pinned: ReadonlySet<string>
  actions: FileActions
  onOpen: (id: string) => void
  /** Shows a folder in the tree. */
  onFolder: (path: string) => void
  /** Takes the IDs in a new order. With it, the owner sorts the list and takes things out of it. */
  onSort?: (ids: string[]) => void
}) {
  const [open, setOpen] = useAppState(kept, (value) => (typeof value === 'boolean' ? value : starts))
  const list = useRef<HTMLDivElement>(null)
  const menuActions = useRef<ContextMenu.Root.Actions>(null)
  const dropped = useRef(false)
  const [focus, setFocus] = useState('')
  const [context, setContext] = useState('')
  const [editing, setEditing] = useState('')
  const [hold, purposeOf] = useHeldPurpose(tree, vault.read)
  const [purpose, setPurpose] = useState('')
  const leaveRow = useNextRow(list, 'entry')
  useListMotion({ box, list, open, ready: tree.byId.size > 0, dropped })

  const ids = entries.map(({ id }) => id)
  const tabStop = [focus, active].find((id) => ids.includes(id)) ?? ids[0]
  const menuEntry = entries.find(({ id }) => id === context)
  const rowElement = (id: string) =>
    list.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(id)}"]`)

  // A row that keys moved or renamed keeps the focus, which is lost when its element moves or goes.
  const moved = useRef('')
  useLayoutEffect(() => {
    if (moved.current) rowElement(moved.current)?.focus()
    moved.current = ''
  }, [entries, editing])

  // Does what a key says. False leaves the key to the rest of the app.
  function press(event: KeyboardEvent<HTMLElement>, id: string) {
    if (event.ctrlKey || event.metaKey) return false
    const index = ids.indexOf(id)
    const next = index + steps[event.key]
    if (event.altKey) {
      if (event.code === 'KeyM') {
        actions.move([entries[index]])
        return true
      }
      if (!onSort || !(event.key in steps)) return false
      if (next < 0 || next >= ids.length) return true
      moved.current = id
      onSort(ids.with(index, ids[next]).with(next, id))
      return true
    }
    if (menuKey(event)) return true
    if (event.key === 'F2') setEditing(id)
    // Backspace is the delete key of a Mac.
    else if (event.key === 'Delete' || event.key === 'Backspace') {
      leaveRow(id)
      void actions.trash([entries[index]])
    } else if (event.key in steps) rowElement(ids[next])?.focus()
    else if (event.key === 'Home') rowElement(ids[0])?.focus()
    else if (event.key === 'End') rowElement(ids.at(-1)!)?.focus()
    else return false
    return true
  }

  function row(entry: Entry) {
    const { id } = entry
    const project = entry.kind === 'folder' ? tree.projects.get(entry.path) : undefined
    const look = presentation(entry, false, project)
    const { title, icon } = entry.kind === 'note' ? standalone(entry) : look
    const glyph = (
      // Dragged to sort the list, even in a drawer that follows swipes.
      <span className="fn-glyph" aria-hidden="true" data-base-ui-swipe-ignore={onSort && ''}>
        {pageImage(tree.paths, project ?? entry, vault) || icon || <look.Glyph size={16} />}
      </span>
    )
    if (editing === id)
      return (
        <div className="fn-item">
          {glyph}
          <NameInput
            entry={entry}
            parent={dirname(entry.path)}
            tree={tree}
            save={(path) => vault.move(id, path)}
            finish={(restore) => {
              setEditing('')
              if (restore) moved.current = id
            }}
          />
        </div>
      )
    return (
      <>
        <button
          className="fn-item"
          data-entry={id}
          data-context={context === id || undefined}
          title={entry.path}
          // A project note has no row in the tree either: its folder stands for it.
          aria-current={active && (active === id || active === project?.id) ? 'page' : undefined}
          aria-haspopup="menu"
          aria-keyshortcuts={onSort && 'Alt+ArrowUp Alt+ArrowDown'}
          tabIndex={id === tabStop ? 0 : -1}
          onFocus={() => setFocus(id)}
          onClick={(event) => {
            if (entry.kind === 'folder') onFolder(entry.path)
            else if (event.altKey && actions.openTab) actions.openTab(entry)
            else onOpen(id)
          }}
          onAuxClick={(event) => {
            if (event.button === 1 && entry.kind !== 'folder' && actions.openTab) {
              event.preventDefault()
              actions.openTab(entry)
            }
          }}
          onKeyDown={(event) => {
            if (!press(event, id)) return
            event.preventDefault()
            event.stopPropagation()
          }}
        >
          {glyph}
          <span className="fn-label">{title}</span>
        </button>
        {onSort && (
          <button
            className="icon fn-add"
            aria-label={`Unpin ${title}`}
            title="Unpin"
            tabIndex={id === tabStop ? 0 : -1}
            onClick={() => {
              leaveRow(id)
              actions.pin([entry], false)
            }}
          >
            <PinOff size={16} />
          </button>
        )}
      </>
    )
  }
  // The focus goes on to another row when this one goes.
  const leaving =
    <Rest extends unknown[], Result>(run: (entries: Entry[], ...rest: Rest) => Result) =>
    (entries: Entry[], ...rest: Rest) => {
      leaveRow(context)
      return run(entries, ...rest)
    }

  const Row = onSort ? SortableRow : PlainRow
  const rows = (
    <RowMenu
      list={list}
      row="entry"
      open={context}
      onOpen={(id) => {
        setContext(id)
        setPurpose(purposeOf(id))
        return true
      }}
      onClose={() => setContext('')}
      label={menuEntry && label(menuEntry)}
      items={
        menuEntry && (
          <EntryMenu
            entries={[menuEntry]}
            projects={tree.projects}
            hidden={tree.hidden}
            pinned={pinned}
            focusedId={focusedId}
            purpose={purpose}
            actions={{
              ...actions,
              // The tree has no row for some of them.
              rename: () => setEditing(context),
              pin: leaving(actions.pin),
              hide: leaving(actions.hide),
              trash: leaving(actions.trash),
            }}
          />
        )
      }
      actions={menuActions}
    >
      <ul>
        {entries.map((entry) => (
          <Row key={entry.id} id={entry.id} still={editing === entry.id}>
            {row(entry)}
          </Row>
        ))}
      </ul>
    </RowMenu>
  )
  return (
    <div ref={box} onPointerDownCapture={hold}>
      {entries.length > 0 && (
        <Collapsible.Root
          render={<section aria-label={name} />}
          className="fn-quick"
          open={open}
          onOpenChange={setOpen}
        >
          <h2>
            <Collapsible.Trigger>
              {name}
              <ChevronRight size={14} />
            </Collapsible.Trigger>
          </h2>
          <Collapsible.Panel className="fn-quick-panel">
            {onSort ? (
              <SortableRows
                ids={ids}
                // Holding an icon before dragging it has opened its menu.
                onStart={() => menuActions.current?.close()}
                onSort={(ids) => {
                  dropped.current = true
                  onSort(ids)
                }}
              >
                {rows}
              </SortableRows>
            ) : (
              rows
            )}
          </Collapsible.Panel>
        </Collapsible.Root>
      )}
    </div>
  )
})

const PlainRow = ({ id, children }: RowProps & { children: ReactNode }) => <li data-row={id}>{children}</li>
