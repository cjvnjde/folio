import { Fragment, memo, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, PointerEvent, Ref } from 'react'
import type { ContextMenu } from '@base-ui/react/context-menu'
import { DndContext } from '@dnd-kit/core'
import { ChevronRight, Folder } from 'lucide-react'
import type { Entry } from '../api'
import { pageIcon } from '../icons/pageIcons'
import type { Vault } from '../sync/types'
import { indent } from '../ui/indent'
import { menuKey } from '../ui/menuKey'
import { RowMenu } from '../ui/RowMenu'
import { shortcutLetter } from '../ui/shortcuts'
import { useNextRow } from '../ui/useNextRow'
import { useStableCallbacks } from '../ui/useStableCallback'
import { dirname } from '../vault/paths'
import { label } from '../vault/titles'
import { EntryMenu } from './EntryMenu'
import { NameInput } from './NameInput'
import { readPurpose } from './PurposeCard'
import { PressedRow, useRowTargets, type PressRow } from './rowDrag'
import { invalidParent, rowPath, visibleRows, type Tree } from './tree'
import { DragPreview, RootDrop, useTreeDrag } from './treeDrag'
import { arrowTarget, findTitle } from './treeKeys'
import { TreeRow, type RowEvents } from './TreeRow'
import type { NavigationProps } from './types'
import { useExpanded } from './useExpanded'
import type { FileActions } from './useFileActions'
import { usePicks } from './usePicks'
import './tree.css'

export interface TreeHandle {
  reveal: (path: string, focus?: boolean) => void
  collapse: () => void
  rename: (entry: Entry) => void
  newFolder: (parent: string) => void
}

// The part of the vault that the tree shows and changes. The whole of it is new
// after every keystroke in a note.
type TreeVault = Pick<Vault, 'loading' | 'online' | 'create' | 'move' | 'read' | 'assetURL'>

export function useTreeVault({ loading, online, create, move, read, assetURL }: Vault): TreeVault {
  return useMemo(
    () => ({ loading, online, create, move, read, assetURL }),
    [loading, online, create, move, read, assetURL],
  )
}

// It is memoized, so everything here has to stay the same while it did not change.
interface TreeProps {
  ref?: Ref<TreeHandle>
  tree: Tree
  /** Rows can only be scrolled to while they are. */
  shown: boolean
  active: string
  vault: TreeVault
  actions: FileActions
  onOpen: NavigationProps['onOpen']
  onError: NavigationProps['onError']
  onDropNote: NavigationProps['onDropNote']
}

export const FileTree = memo(function FileTree({
  ref,
  tree,
  shown,
  active,
  vault,
  actions,
  onOpen,
  onError,
  onDropNote,
}: TreeProps) {
  const root = useRef<HTMLDivElement>(null)
  const menuActions = useRef<ContextMenu.Root.Actions>(null)
  const { expanded, expand, toggle, collapse } = useExpanded(tree)
  const rows = useMemo(() => visibleRows(tree, expanded), [tree, expanded])
  const { picked, group, ...picks } = usePicks(tree, rows, active)
  const drag = useTreeDrag({
    tree,
    move: vault.move,
    expand,
    group,
    // Holding an icon before dragging it has opened its menu.
    onStart: () => menuActions.current?.close(),
    onDropNote,
    onError,
  })
  const dragContext = useRowTargets(drag.context, (id) => tree.byId.has(id))
  const pressRow = useRef<PressRow>(null)
  const [focus, setFocus] = useState('')
  const [editing, setEditing] = useState('')
  const draftId = useRef(0)
  const [draft, setDraft] = useState<{ parent: string; id: number }>()
  const [context, setContext] = useState('')
  // What the row under a finger is for. It is read while the finger waits for the menu, so that
  // this doesn't grow after it has opened.
  const held = useRef<{ id: string; purpose: string }>(undefined)
  const [purpose, setPurpose] = useState('')
  const leaveRow = useNextRow(root, 'entry')
  const menuEntries = context ? group(context) : []
  const [reveal, setReveal] = useState<{ path: string; focus: boolean }>()
  const activePath = tree.byId.get(active)?.path
  // The row of the open note.
  const activeRow = activePath && tree.paths.get(rowPath(tree, activePath))?.id
  const empty = !rows.length && !draft
  const tabStop = rows.some((row) => row.entry.id === focus)
    ? focus
    : rows.some((row) => row.entry.id === activeRow)
      ? activeRow
      : rows[0]?.entry.id
  const typeAhead = useRef({ text: '', time: 0 })

  const rowIndex = (id: string) => rows.findIndex((row) => row.entry.id === id)
  function rowElement(id: string) {
    return root.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(id)}"]`)
  }
  useLayoutEffect(() => {
    if (activePath) setReveal({ path: activePath, focus: false })
  }, [activePath])
  useLayoutEffect(() => {
    if (!reveal || !shown) return
    const index = rows.findIndex((row) => row.entry.path === reveal.path)
    if (index === -1) {
      // An attachment never gets a row, nor does a folder that only keeps them, nor the note
      // of a project. The folder around it is shown in its place.
      const entry = tree.paths.get(reveal.path)
      const folder = dirname(reveal.path)
      if (entry && (!tree.byId.has(entry.id) || rowPath(tree, reveal.path) === folder))
        setReveal(folder ? { ...reveal, path: folder } : undefined)
      else expand(folder)
      return
    }
    const item = rowElement(rows[index].entry.id)!
    if (reveal.focus) item.focus({ preventScroll: true })
    item.scrollIntoView({ block: 'nearest' })
    setReveal(undefined)
  }, [reveal, shown, rows, tree, expand])
  useImperativeHandle(
    ref,
    () => ({
      reveal(path, focus = true) {
        const row = rowPath(tree, path)
        // A folder opens, but not only because its project note is looked for.
        if (row === path) expand(path)
        setReveal({ path: row, focus })
      },
      collapse,
      rename(entry) {
        expand(dirname(entry.path))
        setEditing(entry.id)
      },
      newFolder(parent) {
        expand(parent)
        setDraft({ parent, id: ++draftId.current })
      },
    }),
    [tree, expand, collapse],
  )

  function hold({ pointerType, target }: PointerEvent) {
    const id = (target as Element).closest<HTMLElement>('[data-entry]')?.dataset.entry
    const row = pointerType === 'touch' && id ? { id, purpose: '' } : undefined
    held.current = row
    if (row) void readPurpose(tree, vault.read, row.id).then((text) => (row.purpose = text))
  }
  function trash(id: string, entries: Entry[]) {
    // The row of a folder stays when only its project note goes.
    if (entries.some((gone) => gone.id === id))
      leaveRow(id, (other) => {
        const { path } = tree.byId.get(other)!
        return !entries.some((gone) => gone.id === other || invalidParent(gone, path))
      })
    return actions.trash(entries)
  }
  function activate(entry: Entry) {
    if (entry.kind === 'folder') toggle(entry)
    else onOpen(entry.id)
  }
  // Cmd/Ctrl-click toggles an entry, Shift-click selects a range and a plain
  // click opens the entry as before and clears the selection.
  function click(event: MouseEvent, entry: Entry) {
    if (event.metaKey || event.ctrlKey) return picks.toggle(entry.id)
    if (event.shiftKey) return picks.pickTo(rowIndex(entry.id))
    picks.start(entry.id)
    activate(entry)
  }
  function typedTitle({ key, timeStamp }: KeyboardEvent, index: number) {
    const state = typeAhead.current
    state.text = (timeStamp - state.time < 700 ? state.text : '') + key
    state.time = timeStamp
    return findTitle(rows, index, state.text)
  }
  // Does what a key says. False leaves the key to the rest of the app.
  function press(event: KeyboardEvent<HTMLDivElement>, index: number) {
    const { entry } = rows[index]
    if ((event.metaKey || event.ctrlKey) && !event.altKey && shortcutLetter(event) === 'a') {
      picks.pickAll()
      return true
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyM') {
      actions.move(group(entry.id))
      return true
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return false
    if (menuKey(event)) return true
    switch (event.key) {
      case 'Escape':
        if (!picked.size) return false
        picks.clear()
        return true
      case 'F2':
        setEditing(entry.id)
        return true
      case 'Delete':
      case 'Backspace': // The delete key of a Mac.
        void trash(entry.id, group(entry.id))
        return true
      case 'Enter':
      case ' ':
        if (event.target !== event.currentTarget) return false
        activate(entry)
        return true
    }
    const next =
      arrowTarget(event.key, rows, index, expanded) ??
      (event.key.length === 1 ? typedTitle(event, index) : undefined)
    if (next === undefined) return false
    if (next === 'toggle') toggle(entry)
    else if (next !== index && rows[next]) {
      rowElement(rows[next].entry.id)?.focus()
      if (event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown'))
        picks.pickAlong(index, next)
    }
    return true
  }

  const events = useStableCallbacks<RowEvents>({
    focus: setFocus,
    press(event, id) {
      if (!press(event, rowIndex(id))) return
      event.preventDefault()
      event.stopPropagation()
    },
    click,
    newNote: ({ path }) => void actions.create('note', path),
    openNote: onOpen,
    drag: (id, event) => pressRow.current?.(id, event),
  })

  // The row of a new folder that has no name yet.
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
    <DndContext {...dragContext}>
      <PressedRow ref={pressRow} />
      <div className="fn-tree-wrap" onPointerDownCapture={hold}>
        <RowMenu
          list={root}
          row="entry"
          open={context}
          onOpen={(id) => {
            if (id === editing || drag.entry) return false
            if (!picked.has(id)) picks.clear()
            setContext(id)
            setPurpose(held.current?.id === id ? held.current.purpose : '')
            return true
          }}
          onClose={() => setContext('')}
          label={
            menuEntries.length > 1 ? `${menuEntries.length} items` : menuEntries[0] && label(menuEntries[0])
          }
          items={
            menuEntries.length > 0 && (
              <>
                {/* A finger can't rest on a row to see it. */}
                {purpose && menuEntries.length === 1 && (
                  <p className="fn-purpose-line" dir="auto">
                    {purpose}
                  </p>
                )}
                <EntryMenu
                  entries={menuEntries}
                  projects={tree.projects}
                  actions={{ ...actions, trash: (entries) => trash(context, entries) }}
                />
              </>
            )
          }
          actions={menuActions}
          className="fn-tree"
          role={empty ? 'status' : 'tree'}
          aria-multiselectable={empty ? undefined : true}
          aria-label="Files"
        >
          {empty && <p className="fn-tree-empty">{vault.loading ? 'Loading files…' : 'No files yet'}</p>}
          {draft?.parent === '' && placeholder(1)}
          {rows.map(({ entry, level, position, count }) => {
            const open = expanded.has(entry.id)
            const project = entry.kind === 'folder' ? tree.projects.get(entry.path) : undefined
            return (
              <Fragment key={entry.id}>
                <TreeRow
                  entry={entry}
                  level={level}
                  position={position}
                  count={count}
                  image={pageIcon(tree.paths, project ?? entry)}
                  project={project}
                  vault={vault}
                  open={open}
                  selected={picked.size ? picked.has(entry.id) : activeRow === entry.id}
                  picked={picked.has(entry.id)}
                  tabStop={tabStop === entry.id}
                  context={context === entry.id}
                  target={drag.target === entry.path}
                  dragging={drag.entry?.id === entry.id}
                  events={events}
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
        </RowMenu>
        {drag.entry && <RootDrop active={drag.target === ''} />}
      </div>
      <DragPreview drag={drag} />
    </DndContext>
  )
})
