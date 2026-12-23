import {
  Fragment,
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ContextMenu } from '@base-ui/react/context-menu'
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import type { CollisionDetection, DragEndEvent } from '@dnd-kit/core'
import { useCombinedRefs } from '@dnd-kit/utilities'
import { ChevronRight, Folder, Plus } from 'lucide-react'
import { BackCloses } from '../ui/BackCloses'
import type { Entry } from '../api'
import type { Vault } from '../sync/types'
import type { NavigationProps } from './types'
import { pageImage } from '../icons/pageIcons'
import { shareTouch } from '../ui/typing'
import { filename, outermost, pathError, presentation } from './files'
import { basename, dirname, join } from '../vault/paths'
import { label } from '../vault/titles'
import { errorMessage } from '../lib/errors'
import type { Tree } from './files'
import { EntryMenu } from './EntryMenu'
import type { FileActions } from './useFileActions'

export interface TreeHandle {
  reveal: (path: string, focus?: boolean) => void
  collapse: () => void
  rename: (entry: Entry) => void
  newFolder: (parent: string) => void
}

// The part of the vault that the tree shows and changes. The whole of it is new
// after every keystroke in a note.
type TreeVault = Pick<Vault, 'loading' | 'online' | 'create' | 'move' | 'assetURL'>

export function useTreeVault({ loading, online, create, move, assetURL }: Vault): TreeVault {
  return useMemo(
    () => ({ loading, online, create, move, assetURL }),
    [loading, online, create, move, assetURL],
  )
}

// It is memoized, so everything here has to stay the same while it did not change.
interface TreeProps {
  tree: Tree
  active: string
  storageKey: string
  vault: TreeVault
  actions: FileActions
  onOpen: NavigationProps['onOpen']
  onError: NavigationProps['onError']
  onDropNote: NavigationProps['onDropNote']
}

function NameInput({
  entry,
  parent,
  tree,
  finish,
  save,
}: {
  entry?: Entry
  parent: string
  tree: Tree
  finish: (focus: boolean) => void
  save: (path: string, focus: boolean) => Promise<void>
}) {
  const input = useRef<HTMLInputElement>(null)
  const cancelled = useRef(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useLayoutEffect(() => {
    input.current!.focus()
    input.current!.select()
    input.current!.scrollIntoView({ block: 'nearest' })
  }, [])
  async function submit(focus: boolean) {
    if (busy) return
    const name = filename(input.current!.value, entry?.kind ?? 'folder', entry?.path)
    if (!focus && !name) return finish(false)
    const problem = pathError(tree, parent, name, entry)
    if (problem) {
      setError(problem)
      return
    }
    const path = join(parent, name)
    try {
      if (entry?.path !== path) {
        setBusy(true)
        await save(path, focus)
      }
      finish(focus)
    } catch (reason) {
      setError(errorMessage(reason))
      setBusy(false)
    }
  }
  return (
    <div
      className="fn-rename"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing || busy) return
        if (event.key === 'Enter') {
          event.preventDefault()
          void submit(true)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          // Restoring focus can synchronously blur the input before it unmounts.
          cancelled.current = true
          finish(true)
        }
      }}
    >
      <input
        ref={input}
        aria-label={entry ? 'Rename' : 'New folder name'}
        readOnly={busy}
        autoComplete="off"
        defaultValue={entry ? label(entry) : 'Untitled'}
        onBlur={() => {
          if (busy || cancelled.current) return
          if (entry) finish(false)
          else void submit(false)
        }}
        onChange={() => setError('')}
      />
      {error && <small role="alert">{error}</small>}
    </div>
  )
}

const rootId = 'vault-root'
const editorId = 'editor'

// Hit-test the painted row, not its unclipped scroll rect. Pointer coordinates
// are viewport-relative even if the tree has auto-scrolled during the drag.
const collision: CollisionDetection = ({ pointerCoordinates }) => {
  if (!pointerCoordinates) return []
  const { x, y } = pointerCoordinates
  const target = document.elementFromPoint(x, y)
  if (target?.closest('.fn-tree-wrap')) {
    return [{ id: target.closest<HTMLElement>('[data-entry]')?.dataset.entry ?? rootId }]
  }
  return target?.closest('.folio-editor') ? [{ id: editorId, data: pointerCoordinates }] : []
}

function destination(tree: Tree, id: string) {
  if (id === rootId) return ''
  const item = tree.byId.get(id)
  if (item) return item.kind === 'folder' ? item.path : dirname(item.path)
}

function useDrag(
  { tree, vault, onDropNote, onError }: TreeProps,
  expand: (path: string) => void,
  group: (id: string) => Entry[],
) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 10 } }))
  const [source, setSource] = useState('')
  const [over, setOver] = useState('')
  const entry = tree.byId.get(source)
  const moving = source ? outermost(group(source)) : []
  const folder = destination(tree, over)
  const problem =
    folder !== undefined
      ? moving
          .filter((item) => dirname(item.path) !== folder)
          .map((item) => pathError(tree, folder, basename(item.path), item))
          .find(Boolean)
      : undefined
  useEffect(() => {
    if (!folder || problem) return
    const timer = setTimeout(() => expand(folder), 550)
    return () => clearTimeout(timer)
  }, [expand, folder, problem])

  function reset() {
    setSource('')
    setOver('')
  }
  async function drop({ active, collisions }: DragEndEvent) {
    reset()
    const hit = collisions?.[0]
    const item = tree.byId.get(String(active.id))
    if (!item || !hit) return
    if (hit.id === editorId) {
      if (item.kind === 'note') onDropNote(item, hit.data!.x, hit.data!.y)
      return
    }
    const parent = destination(tree, String(hit.id))
    if (parent === undefined) return
    const items = outermost(group(item.id)).filter((entry) => dirname(entry.path) !== parent)
    for (const entry of items) {
      const error = pathError(tree, parent, basename(entry.path), entry)
      if (error) return onError(error)
    }
    try {
      for (const entry of items) await vault.move(entry.id, join(parent, basename(entry.path)))
      if (items.length) expand(parent)
    } catch (reason) {
      onError(errorMessage(reason))
    }
  }
  return { sensors, entry, moving, folder, problem, setSource, setOver, reset, drop }
}

function readExpanded(key: string): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(key) ?? '[]'))
  } catch {
    return new Set()
  } // Storage may be blocked by browser privacy settings.
}

interface Row {
  entry: Entry
  level: number
  position: number
  count: number
}

function indent(level: number) {
  return { paddingInlineStart: `min(${7 + 20 * (level - 1)}px, 48%)` }
}

function TreeRow({
  row: { entry, level, position, count },
  image,
  open,
  selected,
  picked,
  tabStop,
  context,
  target,
  onFocus,
  onKeyDown,
  activate,
  newNote,
  children,
}: {
  row: Row
  image: ReactNode
  open: boolean
  selected: boolean
  picked: boolean
  tabStop: boolean
  context: boolean
  target: boolean
  onFocus: () => void
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void
  activate: (event: MouseEvent) => void
  newNote: (parent: string) => void
  children?: ReactNode
}) {
  const folder = entry.kind === 'folder'
  const { title, icon, Glyph } = presentation(entry, open)
  const drag = useDraggable({ id: entry.id, disabled: !!children })
  const drop = useDroppable({ id: entry.id })
  const ref = useCombinedRefs(drag.setNodeRef, drop.setNodeRef)
  return (
    <div
      ref={ref}
      role="treeitem"
      data-entry={entry.id}
      title={entry.path}
      aria-label={title}
      className="fn-item"
      data-context={context || undefined}
      data-picked={picked || undefined}
      data-target={target || undefined}
      data-dragging={drag.isDragging || undefined}
      tabIndex={!children && tabStop ? 0 : -1}
      aria-selected={selected}
      aria-expanded={folder ? open : undefined}
      aria-level={level}
      aria-setsize={count}
      aria-posinset={position}
      aria-haspopup="menu"
      style={indent(level)}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      onClick={activate}
      onPointerDown={(event) => {
        // Keep ordinary touch swipes available for scrolling the tree.
        if (event.pointerType === 'touch' && !(event.target as Element).closest('.fn-glyph')) return
        drag.listeners?.onPointerDown(event)
      }}
    >
      {folder && <ChevronRight className="fn-arrow" size={14} />}
      {/* Dragged to move the file, even in a drawer that follows swipes. */}
      <span className="fn-glyph" aria-hidden="true" data-base-ui-swipe-ignore="">
        {image || (icon && !children ? icon : <Glyph size={16} />)}
      </span>
      {children || (
        <>
          <span className="fn-label">{title}</span>
          {folder && (
            <button
              type="button"
              className="icon fn-add"
              aria-label={`New note in ${title}`}
              title="New note"
              tabIndex={tabStop ? 0 : -1}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation()
                newNote(entry.path)
              }}
            >
              <Plus size={16} />
            </button>
          )}
        </>
      )}
    </div>
  )
}

function RootDrop({ active }: { active: boolean }) {
  const { setNodeRef } = useDroppable({ id: rootId })
  return (
    <div ref={setNodeRef} className="fn-drop" data-target={active || undefined}>
      Move to vault root
    </div>
  )
}

export default memo(
  forwardRef<TreeHandle, TreeProps>(function FileTree(props, ref) {
    const { tree, active, storageKey, vault, actions, onOpen } = props
    const root = useRef<HTMLDivElement>(null)
    const menuActions = useRef<ContextMenu.Root.Actions>(null)
    const [expanded, setExpanded] = useState(() => readExpanded(storageKey))
    const [focus, setFocus] = useState('')
    const [editing, setEditing] = useState('')
    const draftId = useRef(0)
    const [draft, setDraft] = useState<{ parent: string; id: number }>()
    const [context, setContext] = useState('')
    // Entries picked with Cmd/Ctrl- or Shift-click, apart from the open note.
    const [picks, setPicks] = useState<Set<string>>(() => new Set())
    const picked = useMemo(() => new Set([...picks].filter((id) => tree.byId.has(id))), [picks, tree])
    const anchor = useRef('')
    const group = (id: string) =>
      picked.has(id) && picked.size > 1
        ? [...picked].map((pick) => tree.byId.get(pick)!).sort((a, b) => a.path.localeCompare(b.path))
        : tree.byId.has(id)
          ? [tree.byId.get(id)!]
          : []
    // The menu keeps its items while it closes.
    const menuEntries = useRef<Entry[]>([])
    if (context) menuEntries.current = group(context)
    const [reveal, setReveal] = useState<{ path: string; focus: boolean }>()
    const activePath = tree.byId.get(active)?.path
    const rows = useMemo(() => {
      const result: Row[] = []
      function walk(folder: string, level: number) {
        const entries = tree.children.get(folder)
        entries?.forEach((entry, index) => {
          result.push({ entry, level, position: index + 1, count: entries.length })
          if (entry.kind === 'folder' && expanded.has(entry.id)) walk(entry.path, level + 1)
        })
      }
      walk('', 1)
      return result
    }, [tree, expanded])
    const empty = !rows.length && !draft
    const tabStop = rows.some((row) => row.entry.id === focus)
      ? focus
      : rows.some((row) => row.entry.id === active)
        ? active
        : rows[0]?.entry.id
    const typeAhead = useRef({ text: '', time: 0 })

    useEffect(() => {
      try {
        localStorage.setItem(storageKey, JSON.stringify([...expanded]))
      } catch {
        /* Keep the in-memory state if browser storage is unavailable. */
      }
    }, [storageKey, expanded])

    const expand = useCallback(
      (path: string) => {
        setExpanded((previous) => {
          let next = previous
          for (let current = path; current; current = dirname(current)) {
            const entry = tree.paths.get(current)
            if (entry?.kind !== 'folder' || previous.has(entry.id)) continue
            if (next === previous) next = new Set(previous)
            next.add(entry.id)
          }
          return next
        })
      },
      [tree],
    )
    const drag = useDrag(props, expand, group)
    function rowElement(id: string) {
      return root.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(id)}"]`)
    }
    useLayoutEffect(() => {
      if (activePath) setReveal({ path: activePath, focus: false })
    }, [activePath])
    useLayoutEffect(() => {
      if (!reveal) return
      const index = rows.findIndex((row) => row.entry.path === reveal.path)
      if (index === -1) {
        expand(reveal.path)
        return
      }
      const item = rowElement(rows[index].entry.id)!
      if (reveal.focus) item.focus({ preventScroll: true })
      item.scrollIntoView({ block: 'nearest' })
      setReveal(undefined)
    }, [reveal, rows, expand])
    useImperativeHandle(
      ref,
      () => ({
        reveal(path, focus = true) {
          expand(path)
          setReveal({ path, focus })
        },
        collapse() {
          setExpanded(new Set())
        },
        rename(entry) {
          expand(dirname(entry.path))
          setEditing(entry.id)
        },
        newFolder(parent) {
          expand(parent)
          setDraft({ parent, id: ++draftId.current })
        },
      }),
      [expand],
    )

    function toggle(entry: Entry) {
      setExpanded((previous) => {
        const next = new Set(previous)
        if (!next.delete(entry.id)) next.add(entry.id)
        return next
      })
    }
    function pickRange(from: number, to: number) {
      setPicks(new Set(rows.slice(Math.min(from, to), Math.max(from, to) + 1).map((row) => row.entry.id)))
    }
    // Cmd/Ctrl-click toggles an entry, Shift-click selects a range and a plain
    // click opens the entry as before and clears the selection.
    function click(event: MouseEvent, entry: Entry, index: number) {
      if (event.metaKey || event.ctrlKey) {
        // The open note starts a new selection, as in a file manager.
        const next = new Set(
          picked.size ? picked : rows.some((row) => row.entry.id === active) ? [active] : [],
        )
        if (!next.delete(entry.id)) next.add(entry.id)
        setPicks(next)
        anchor.current = entry.id
        return
      }
      if (event.shiftKey) {
        const from = rows.findIndex((row) => row.entry.id === (anchor.current || active))
        pickRange(from === -1 ? index : from, index)
        return
      }
      setPicks(new Set())
      anchor.current = entry.id
      if (entry.kind === 'folder') toggle(entry)
      else onOpen(entry.id)
    }
    function keys(event: KeyboardEvent<HTMLDivElement>, index: number) {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        event.stopPropagation()
        pickRange(0, rows.length - 1)
        return
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyM') {
        event.preventDefault()
        event.stopPropagation()
        actions.move(rows[index].entry)
        return
      }
      if (event.altKey || event.ctrlKey || event.metaKey) return
      const entry = rows[index].entry
      let next = index
      switch (event.key) {
        case 'Escape':
          if (!picked.size) return
          setPicks(new Set())
          break
        case 'ArrowUp':
          next--
          break
        case 'ArrowDown':
          next++
          break
        case 'Home':
          next = 0
          break
        case 'End':
          next = rows.length - 1
          break
        case 'ArrowLeft':
          if (expanded.has(entry.id)) toggle(entry)
          else next = rows.findIndex((row) => row.entry.path === dirname(entry.path))
          break
        case 'ArrowRight':
          if (entry.kind === 'folder') {
            if (!expanded.has(entry.id)) toggle(entry)
            else if (tree.children.has(entry.path)) next++
          }
          break
        case 'F2':
          setEditing(entry.id)
          break
        case 'Delete':
          void actions.trash(group(entry.id))
          break
        case 'ContextMenu':
        case 'F10': {
          if (event.key === 'F10' && !event.shiftKey) return
          const rect = event.currentTarget.getBoundingClientRect()
          event.currentTarget.dispatchEvent(
            new MouseEvent('contextmenu', {
              bubbles: true,
              cancelable: true,
              clientX: rect.left + 20,
              clientY: rect.bottom,
            }),
          )
          break
        }
        case 'Enter':
        case ' ':
          if (event.target !== event.currentTarget) return
          if (entry.kind === 'folder') toggle(entry)
          else onOpen(entry.id)
          break
        default: {
          if (event.key.length !== 1) return
          const state = typeAhead.current
          const now = event.timeStamp
          state.text = (now - state.time < 700 ? state.text : '') + event.key.toLocaleLowerCase()
          state.time = now
          for (let step = 1; step <= rows.length; step++) {
            const candidate = (index + step) % rows.length
            if (presentation(rows[candidate].entry).title.toLocaleLowerCase().startsWith(state.text)) {
              next = candidate
              break
            }
          }
        }
      }
      event.preventDefault()
      event.stopPropagation()
      if (next !== index && rows[next]) {
        rowElement(rows[next].entry.id)?.focus()
        if (event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
          if (!picked.size) anchor.current = entry.id
          const from = rows.findIndex((row) => row.entry.id === anchor.current)
          pickRange(from === -1 ? index : from, next)
        }
      }
    }

    function placeholder(level: number) {
      if (!draft) return null
      const { parent } = draft
      return (
        <div className="fn-item" style={indent(level)} role="treeitem" aria-level={level}>
          <ChevronRight className="fn-arrow" size={14} />
          <Folder size={16} />
          <NameInput
            key={draft.id}
            tree={tree}
            parent={parent}
            save={async (path, focus) => {
              const entry = await vault.create(path, 'folder')
              if (focus) setReveal({ path: entry.path, focus: true })
            }}
            finish={(focus) => {
              setDraft((current) => (current === draft ? undefined : current))
              if (focus && parent) {
                const folder = tree.paths.get(parent)
                if (folder) rowElement(folder.id)?.focus()
              }
            }}
          />
        </div>
      )
    }

    return (
      <DndContext
        sensors={drag.sensors}
        collisionDetection={collision}
        onDragStart={({ active }) => {
          // Holding an icon before dragging it has opened its menu.
          menuActions.current?.close()
          drag.setSource(String(active.id))
        }}
        onDragOver={({ over }) => drag.setOver(over ? String(over.id) : '')}
        onDragEnd={drag.drop}
        onDragCancel={drag.reset}
      >
        <div className="fn-tree-wrap">
          <ContextMenu.Root
            actionsRef={menuActions}
            onOpenChange={(open, details) => {
              if (!open) {
                if (details.reason === 'escape-key') rowElement(context)?.focus()
                setContext('')
                return
              }
              const target = details.event.target
              const item = target instanceof Element && target.closest<HTMLElement>('[data-entry]')
              if (!item || !item.dataset.entry || item.dataset.entry === editing || drag.entry) {
                details.cancel()
                return
              }
              item.focus({ preventScroll: true })
              if (!picked.has(item.dataset.entry)) setPicks(new Set())
              setContext(item.dataset.entry)
            }}
          >
            <ContextMenu.Trigger
              onTouchStart={shareTouch}
              ref={root}
              className="fn-tree"
              role={empty ? 'status' : 'tree'}
              aria-multiselectable={empty ? undefined : true}
              aria-label="Files"
            >
              {empty && <p className="fn-tree-empty">{vault.loading ? 'Loading files…' : 'No files yet'}</p>}
              {draft?.parent === '' && placeholder(1)}
              {rows.map((row, index) => {
                const { entry, level } = row
                const open = expanded.has(entry.id)
                return (
                  <Fragment key={entry.id}>
                    <TreeRow
                      row={row}
                      image={pageImage(tree.paths, entry, vault)}
                      open={open}
                      selected={picked.size ? picked.has(entry.id) : active === entry.id}
                      picked={picked.has(entry.id)}
                      tabStop={tabStop === entry.id}
                      context={context === entry.id}
                      target={drag.folder === entry.path && !drag.problem}
                      onFocus={() => setFocus(entry.id)}
                      onKeyDown={(event) => keys(event, index)}
                      activate={(event) => click(event, entry, index)}
                      newNote={(parent) => void actions.create('note', parent)}
                    >
                      {editing === entry.id && (
                        <NameInput
                          entry={entry}
                          parent={dirname(entry.path)}
                          tree={tree}
                          save={(path) => vault.move(entry.id, path)}
                          finish={(restore) => {
                            setEditing('')
                            if (restore) rowElement(entry.id)?.focus()
                          }}
                        />
                      )}
                    </TreeRow>
                    {open && draft?.parent === entry.path && placeholder(level + 1)}
                  </Fragment>
                )
              })}
            </ContextMenu.Trigger>
            <ContextMenu.Portal>
              <ContextMenu.Positioner className="fn-context" sideOffset={3}>
                <ContextMenu.Popup
                  className="menu"
                  aria-label={
                    menuEntries.current.length > 1
                      ? `${menuEntries.current.length} items`
                      : menuEntries.current[0] && label(menuEntries.current[0])
                  }
                  finalFocus={false}
                >
                  {menuEntries.current.length > 0 && (
                    <EntryMenu entries={menuEntries.current} actions={actions} />
                  )}
                  <BackCloses />
                </ContextMenu.Popup>
              </ContextMenu.Positioner>
            </ContextMenu.Portal>
          </ContextMenu.Root>
          {drag.entry && <RootDrop active={drag.folder === '' && !drag.problem} />}
        </div>
        {createPortal(
          <DragOverlay dropAnimation={null} style={{ pointerEvents: 'none' }}>
            {drag.entry && (
              <div className="fn-drag" data-invalid={!!drag.problem || undefined}>
                {drag.problem || (drag.moving.length > 1 ? `${drag.moving.length} items` : label(drag.entry))}
              </div>
            )}
          </DragOverlay>,
          document.body,
        )}
      </DndContext>
    )
  }),
)
