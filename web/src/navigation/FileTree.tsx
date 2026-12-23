import { Fragment, memo, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, Ref } from 'react'
import { ContextMenu } from '@base-ui/react/context-menu'
import { DndContext } from '@dnd-kit/core'
import { ChevronRight, Folder } from 'lucide-react'
import type { Entry } from '../api'
import { pageImage } from '../icons/pageIcons'
import type { Vault } from '../sync/types'
import { BackCloses } from '../ui/BackCloses'
import { shareTouch } from '../ui/typing'
import { dirname } from '../vault/paths'
import { label } from '../vault/titles'
import { EntryMenu } from './EntryMenu'
import { NameInput } from './NameInput'
import { visibleRows, type Tree } from './tree'
import { DragPreview, RootDrop, useTreeDrag } from './treeDrag'
import { arrowTarget, findTitle } from './treeKeys'
import { indent, TreeRow } from './TreeRow'
import type { NavigationProps } from './types'
import { useExpanded } from './useExpanded'
import type { FileActions } from './useFileActions'
import { usePicks } from './usePicks'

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
  ref?: Ref<TreeHandle>
  tree: Tree
  active: string
  storageKey: string
  vault: TreeVault
  actions: FileActions
  onOpen: NavigationProps['onOpen']
  onError: NavigationProps['onError']
  onDropNote: NavigationProps['onDropNote']
}

export const FileTree = memo(function FileTree({
  ref,
  tree,
  active,
  storageKey,
  vault,
  actions,
  onOpen,
  onError,
  onDropNote,
}: TreeProps) {
  const root = useRef<HTMLDivElement>(null)
  const menuActions = useRef<ContextMenu.Root.Actions>(null)
  const { expanded, expand, toggle, collapse } = useExpanded(storageKey, tree)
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
  const [focus, setFocus] = useState('')
  const [editing, setEditing] = useState('')
  const draftId = useRef(0)
  const [draft, setDraft] = useState<{ parent: string; id: number }>()
  const [context, setContext] = useState('')
  // The menu keeps its items while it closes.
  const menuEntries = useRef<Entry[]>([])
  if (context) menuEntries.current = group(context)
  const [reveal, setReveal] = useState<{ path: string; focus: boolean }>()
  const activePath = tree.byId.get(active)?.path
  const empty = !rows.length && !draft
  const tabStop = rows.some((row) => row.entry.id === focus)
    ? focus
    : rows.some((row) => row.entry.id === active)
      ? active
      : rows[0]?.entry.id
  const typeAhead = useRef({ text: '', time: 0 })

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
    [expand, collapse],
  )

  function activate(entry: Entry) {
    if (entry.kind === 'folder') toggle(entry)
    else onOpen(entry.id)
  }
  // Cmd/Ctrl-click toggles an entry, Shift-click selects a range and a plain
  // click opens the entry as before and clears the selection.
  function click(event: MouseEvent, entry: Entry, index: number) {
    if (event.metaKey || event.ctrlKey) return picks.toggle(entry.id)
    if (event.shiftKey) return picks.pickTo(index)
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
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'a') {
      picks.pickAll()
      return true
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyM') {
      actions.move(entry)
      return true
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return false
    switch (event.key) {
      case 'Escape':
        if (!picked.size) return false
        picks.clear()
        return true
      case 'F2':
        setEditing(entry.id)
        return true
      case 'Delete':
        void actions.trash(group(entry.id))
        return true
      case 'ContextMenu':
      case 'F10': {
        if (event.key === 'F10' && !event.shiftKey) return false
        const rect = event.currentTarget.getBoundingClientRect()
        event.currentTarget.dispatchEvent(
          new window.MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: rect.left + 20,
            clientY: rect.bottom,
          }),
        )
        return true
      }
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
    <DndContext {...drag.context}>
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
            if (!picked.has(item.dataset.entry)) picks.clear()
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
                    target={drag.target === entry.path}
                    onFocus={() => setFocus(entry.id)}
                    onKeyDown={(event) => {
                      if (!press(event, index)) return
                      event.preventDefault()
                      event.stopPropagation()
                    }}
                    onClick={(event) => click(event, entry, index)}
                    newNote={() => void actions.create('note', entry.path)}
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
        {drag.entry && <RootDrop active={drag.target === ''} />}
      </div>
      <DragPreview drag={drag} />
    </DndContext>
  )
})
