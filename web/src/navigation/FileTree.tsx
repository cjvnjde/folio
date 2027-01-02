import { Fragment, memo, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, ReactNode, Ref, RefObject } from 'react'
import type { ContextMenu } from '@base-ui/react/context-menu'
import { DndContext } from '@dnd-kit/core'
import { ChevronRight, Folder } from 'lucide-react'
import type { Entry } from '../api'
import { pageIcon } from '../icons/pageIcons'
import type { Vault } from '../sync/types'
import { indent } from './indent'
import { menuKey } from '../ui/menuKey'
import { RowMenu } from '../ui/RowMenu'
import { shortcutLetter } from '../ui/shortcuts'
import { useNextRow } from '../ui/useNextRow'
import { useStableCallbacks } from '../ui/useStableCallback'
import { dirname } from '../vault/paths'
import { label } from '../vault/titles'
import { EntryMenu } from './EntryMenu'
import { NameInput } from './NameInput'
import { useHeldPurpose } from './PurposeCard'
import { PressedRow, useRowTargets, type PressRow } from './rowDrag'
import { ScopeHeader } from './ScopeHeader'
import {
  ancestorsOf,
  hasRow,
  inFolder,
  invalidParent,
  placed,
  rowPath,
  staysIfHidden,
  visibleRows,
  type Tree,
} from './tree'
import { DragPreview, isDropTarget, RootDrop, useTreeDrag } from './treeDrag'
import { arrowTarget, findTitle } from './treeKeys'
import { TreeRow, type RowEvents } from './TreeRow'
import type { NavigationProps } from './types'
import { useExpanded } from './useExpanded'
import type { FileActions } from './useFileActions'
import { useFolding } from './useFolding'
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
  /** The folder temporarily shown as the tree root, if any. */
  rootFolder?: Entry
  vaultName: string
  /** Rows can only be scrolled to while they are. */
  shown: boolean
  active: string
  vault: TreeVault
  pinned: ReadonlySet<string>
  /** Where these are, above the tree. */
  pinnedList: RefObject<HTMLElement | null>
  /** Wrapper observed for horizontal scroll measurements. */
  treeWrap: RefObject<HTMLDivElement | null>
  actions: FileActions
  onFocusFolder: (folderId: string) => void
  panToRow: (row: HTMLElement | null | undefined) => void
  onOpen: NavigationProps['onOpen']
  onError: NavigationProps['onError']
  onDropNote: NavigationProps['onDropNote']
}

/** Whether nothing of a row is scrolled out of the sidebar. */
function isInView(row: Element | null | undefined) {
  if (!row) return false
  const { top, bottom } = row.getBoundingClientRect()
  const view = row.closest('.fn-view')!.getBoundingClientRect()
  return top >= view.top && bottom <= view.bottom
}

export const FileTree = memo(function FileTree({
  ref,
  tree,
  rootFolder,
  vaultName,
  shown,
  active,
  vault,
  pinned,
  pinnedList,
  treeWrap,
  actions,
  onFocusFolder,
  panToRow,
  onOpen,
  onError,
  onDropNote,
}: TreeProps) {
  const root = useRef<HTMLDivElement>(null)
  const menuActions = useRef<ContextMenu.Root.Actions>(null)
  const rootPath = rootFolder?.path ?? ''
  const rootId = rootFolder?.id ?? ''
  const ancestors = useMemo(() => (rootFolder ? ancestorsOf(tree, rootFolder.path) : []), [tree, rootFolder])
  const { expanded, expand, toggle, collapse } = useExpanded(tree)
  const rows = useMemo(() => visibleRows(tree, expanded, rootPath), [tree, expanded, rootPath])
  const { picked, group, ...picks } = usePicks(tree, rows, active)
  const drag = useTreeDrag({
    tree,
    rootPath,
    move: vault.move,
    expand,
    group,
    // Holding an icon before dragging it has opened its menu.
    onStart: () => menuActions.current?.close(),
    onDropNote,
    onError,
  })
  const dragContext = useRowTargets(drag.context, (id) => isDropTarget(tree, id))
  const pressRow = useRef<PressRow>(null)
  const [focus, setFocus] = useState('')
  const [editing, setEditing] = useState('')
  const draftId = useRef(0)
  const [draft, setDraft] = useState<{ parent: string; id: number }>()
  const [context, setContext] = useState('')
  const [hold, purposeOf] = useHeldPurpose(tree, vault.read)
  const [purpose, setPurpose] = useState('')
  const leaveRow = useNextRow(root, 'entry')
  const menuEntries = context ? group(context) : []
  const [reveal, setReveal] = useState<{ path: string; focus: boolean }>()
  const scrolled = useRef(false)
  const previousRootId = useRef(rootId)
  const activePath = placed(tree, active)?.path
  // The row of the open note, and the folder whose vertical rail leads to it.
  const activeRowPath = activePath ? rowPath(tree, activePath) : ''
  const activeRow = activeRowPath ? tree.paths.get(activeRowPath)?.id : undefined
  const activeParent = activeRowPath ? dirname(activeRowPath) : ''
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
  // Keep keyboard focus anchored in the sidebar when drilling into or stepping out of a folder.
  useLayoutEffect(() => {
    const prev = previousRootId.current
    if (prev === rootId) return
    previousRootId.current = rootId
    picks.clear()
    if (reveal?.focus) return
    const inSidebar = document.activeElement === document.body || !!document.activeElement?.closest('.fn-nav')
    if (!shown || !inSidebar) return
    const target =
      (prev && rowElement(prev)) ||
      (rows[0] && rowElement(rows[0].entry.id)) ||
      root.current?.closest('.fn-view')?.querySelector<HTMLElement>('.fn-scope-back')
    target?.focus({ preventScroll: true })
  }, [rootId, shown, rows, picks, reveal])
  useLayoutEffect(() => {
    if (activePath) setReveal({ path: activePath, focus: false })
  }, [activePath])
  useLayoutEffect(() => {
    if (!reveal || !shown) return
    // What is hidden has no row, and the folder around it is shown in its place.
    const path = rowPath(tree, reveal.path)
    if (!path || (rootPath && !inFolder(path, rootPath))) return setReveal(undefined)
    const row = rows.find(({ entry }) => entry.path === path)
    if (!row) return expand(dirname(path))
    const item = rowElement(row.entry.id)!
    if (reveal.focus) item.focus({ preventScroll: true })
    // The list with the pinned files stays in view after one of them was opened there.
    if (reveal.focus || !isInView(pinnedList.current?.querySelector('[aria-current]'))) {
      const { top } = item.getBoundingClientRect()
      item.scrollIntoView({ block: 'nearest' })
      panToRow(item)
      scrolled.current = item.getBoundingClientRect().top !== top
    }
    setReveal(undefined)
  }, [reveal, shown, rows, tree, rootPath, expand, pinnedList, panToRow])
  useLayoutEffect(() => {
    if (editing) panToRow(rowElement(editing))
  }, [editing, panToRow])
  useLayoutEffect(() => {
    if (draft) panToRow(root.current?.querySelector<HTMLElement>('.fn-item:has(.fn-rename)'))
  }, [draft, panToRow])
  const going = useFolding(root, tree, expanded, scrolled, rootPath)
  useImperativeHandle(
    ref,
    () => ({
      reveal(path, focus = true) {
        // A folder opens, also for an attachment in it, but not only because its project note is
        // looked for.
        if (tree.paths.get(path)?.kind !== 'note' && path !== rootPath) expand(path)
        setReveal({ path, focus })
      },
      collapse: () => collapse(rootPath),
      rename(entry) {
        if (dirname(entry.path) !== rootPath) expand(dirname(entry.path))
        setEditing(entry.id)
      },
      newFolder(parent) {
        if (parent && parent !== rootPath) expand(parent)
        setDraft({ parent, id: ++draftId.current })
      },
    }),
    [tree, rootPath, expand, collapse],
  )

  // The focus goes on to another row when this one goes with these entries.
  function leave(id: string, entries: Entry[], kept = (_entry: Entry) => false) {
    // The row of a folder stays when only its project note goes, or when the open note keeps it.
    if (entries.some((gone) => gone.id === id && !kept(gone)))
      leaveRow(id, (other) => {
        const entry = tree.byId.get(other)!
        return kept(entry) || !entries.some((gone) => gone.id === other || invalidParent(gone, entry.path))
      })
  }
  function trash(id: string, entries: Entry[]) {
    leave(id, entries)
    return actions.trash(entries)
  }
  function hide(id: string, entries: Entry[], hide: boolean) {
    if (hide && !tree.showsHidden) leave(id, entries, (entry) => staysIfHidden(tree, active, entry))
    actions.hide(entries, hide)
  }
  function activate(entry: Entry) {
    if (entry.kind === 'folder') toggle(entry)
    else onOpen(entry.id)
  }
  // Cmd/Ctrl-click toggles an entry, Shift-click selects a range, Alt-click focuses
  // a folder (or opens a file in a new tab), and a plain click opens the entry as before.
  function click(event: MouseEvent, entry: Entry) {
    if (event.metaKey || event.ctrlKey) return picks.toggle(entry.id)
    if (event.shiftKey) return picks.pickTo(rowIndex(entry.id))
    if (event.altKey) {
      picks.clear()
      if (entry.kind === 'folder') onFocusFolder(entry.id)
      else if (actions.openTab) actions.openTab(entry)
      else activate(entry)
      return
    }
    picks.start(entry.id)
    activate(entry)
  }
  function auxClick(event: MouseEvent, entry: Entry) {
    if (event.button !== 1 || entry.kind === 'folder' || !actions.openTab) return
    event.preventDefault()
    actions.openTab(entry)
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
    if (event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.code === 'KeyM') {
        actions.move(group(entry.id))
        return true
      }
      if ((event.key === 'ArrowRight' || event.key === 'ArrowDown') && entry.kind === 'folder') {
        onFocusFolder(entry.id)
        return true
      }
      if ((event.key === 'ArrowLeft' || event.key === 'ArrowUp') && rootFolder) {
        onFocusFolder(ancestors.at(-2)?.id ?? '')
        return true
      }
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
      const target = rowElement(rows[next].entry.id)
      target?.focus()
      panToRow(target)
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
    auxClick,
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
        <span className="fn-glyph" aria-hidden="true">
          <Folder size={16} />
        </span>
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

  // The rows of a folder, with those that are still going.
  function draw(folder: string, level: number): ReactNode {
    const entries =
      tree.children.get(folder)?.filter((entry) => hasRow(tree, entry) || going.rows.has(entry.id)) ?? []
    const count = entries.filter((entry) => hasRow(tree, entry)).length
    let position = 0
    return entries.map((entry) => {
      const gone = !hasRow(tree, entry)
      const open = expanded.has(entry.id)
      const project = entry.kind === 'folder' ? tree.projects.get(entry.path) : undefined
      return (
        <Fragment key={entry.id}>
          <TreeRow
            entry={entry}
            level={level}
            position={gone ? 0 : ++position}
            count={count}
            image={pageIcon(tree.paths, project ?? entry)}
            project={project}
            vault={vault}
            open={open}
            hidden={tree.hidden.has(entry.id)}
            gone={gone}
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
          {(open || going.folders.has(entry.id)) && (
            <div
              role="group"
              className="fn-inside"
              data-folder={entry.id}
              data-active-branch={activeParent === entry.path || undefined}
              style={indent(level)}
              inert={gone || !open}
            >
              {open && draft?.parent === entry.path && placeholder(level + 1)}
              {draw(entry.path, level + 1)}
            </div>
          )}
        </Fragment>
      )
    })
  }

  const rootProject = rootFolder ? tree.projects.get(rootFolder.path) : undefined
  return (
    <DndContext {...dragContext}>
      <PressedRow ref={pressRow} />
      {rootFolder && (
        <ScopeHeader
          vaultName={vaultName}
          ancestors={ancestors}
          project={rootProject}
          image={pageIcon(tree.paths, rootProject ?? rootFolder)}
          vault={vault}
          activeProject={!!rootProject && active === rootProject.id}
          dropTarget={drag.entry ? drag.target : undefined}
          onFocus={onFocusFolder}
          onOpenProject={onOpen}
        />
      )}
      <div ref={treeWrap} className="fn-tree-wrap" onPointerDownCapture={hold}>
        <RowMenu
          list={root}
          row="entry"
          open={context}
          onOpen={(id) => {
            if (id === editing || drag.entry) return false
            if (!picked.has(id)) picks.clear()
            setContext(id)
            setPurpose(purposeOf(id))
            return true
          }}
          onClose={() => setContext('')}
          label={
            menuEntries.length > 1 ? `${menuEntries.length} items` : menuEntries[0] && label(menuEntries[0])
          }
          items={
            menuEntries.length > 0 && (
              <EntryMenu
                entries={menuEntries}
                projects={tree.projects}
                hidden={tree.hidden}
                pinned={pinned}
                focusedId={rootId}
                purpose={purpose}
                actions={{
                  ...actions,
                  trash: (entries) => trash(context, entries),
                  hide: (entries, away) => hide(context, entries, away),
                }}
              />
            )
          }
          actions={menuActions}
          className="fn-tree"
          role={empty ? 'status' : 'tree'}
          aria-multiselectable={empty ? undefined : true}
          aria-label="Files"
        >
          {empty && (
            <p className="fn-tree-empty">
              {vault.loading ? 'Loading files…' : rootFolder ? 'This folder is empty' : 'No files yet'}
            </p>
          )}
          {draft?.parent === rootPath && placeholder(1)}
          {draw(rootPath, 1)}
        </RowMenu>
        {drag.entry && (
          <RootDrop active={drag.target === rootPath} name={rootFolder ? label(rootFolder) : undefined} />
        )}
      </div>
      <DragPreview drag={drag} />
    </DndContext>
  )
})
