import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { DragOverlay, PointerSensor, useDroppable, useSensor, useSensors } from '@dnd-kit/core'
import type { CollisionDetection, DndContextProps } from '@dnd-kit/core'
import type { Entry } from '../api'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { basename, dirname, join } from '../vault/paths'
import { label } from '../vault/titles'
import { moveError, outermost, type Tree } from './tree'
import type { NavigationProps } from './types'

const rootId = 'vault-root'
const folderPrefix = 'folder:'
const editorId = 'editor'

/** Whether a collision ID represents a tree row or breadcrumb drop folder. */
export const isDropTarget = (tree: Tree, id: string) => tree.byId.has(id) || id.startsWith(folderPrefix)

// Hit-test the painted row, not its unclipped scroll rect. Pointer coordinates
// are viewport-relative even if the tree has auto-scrolled during the drag.
const collision: CollisionDetection = ({ pointerCoordinates }) => {
  if (!pointerCoordinates) return []
  const { x, y } = pointerCoordinates
  const target = document.elementFromPoint(x, y)
  const dropFolder = target?.closest<HTMLElement>('[data-drop-folder]')
  if (dropFolder) {
    return [{ id: `${folderPrefix}${dropFolder.dataset.dropFolder ?? ''}` }]
  }
  if (target?.closest('.fn-tree-wrap')) {
    return [{ id: target.closest<HTMLElement>('[data-entry]')?.dataset.entry ?? rootId }]
  }
  return target?.closest('.folio-editor') ? [{ id: editorId, data: pointerCoordinates }] : []
}

function destination(tree: Tree, id: string, rootPath: string) {
  if (id === rootId) return rootPath
  if (id.startsWith(folderPrefix)) return id.slice(folderPrefix.length)
  const item = tree.byId.get(id)
  if (item) return item.kind === 'folder' ? item.path : dirname(item.path)
}

/** Moves entries by dragging them onto a folder, or into the open note as a link. */
export function useTreeDrag({
  tree,
  rootPath = '',
  move,
  expand,
  group,
  onStart,
  onDropNote,
  onError,
}: {
  tree: Tree
  /** The folder currently shown as the tree root, or '' for the whole vault. */
  rootPath?: string
  move: Vault['move']
  expand: (path: string) => void
  // The entries that go along with a dragged one.
  group: (id: string) => Entry[]
  onStart: () => void
} & Pick<NavigationProps, 'onDropNote' | 'onError'>) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 10 } }))
  const [source, setSource] = useState('')
  const [over, setOver] = useState('')
  const entry = tree.byId.get(source)
  const moving = source ? outermost(group(source)) : []
  const folder = destination(tree, over, rootPath)
  const problem = folder === undefined ? undefined : moveError(tree, folder, moving)
  useEffect(() => {
    if (!folder || problem) return
    const timer = setTimeout(() => expand(folder), 550)
    return () => clearTimeout(timer)
  }, [expand, folder, problem])

  function reset() {
    setSource('')
    setOver('')
  }
  const context: DndContextProps = {
    sensors,
    collisionDetection: collision,
    onDragStart({ active }) {
      onStart()
      setSource(String(active.id))
    },
    onDragOver: ({ over }) => setOver(over ? String(over.id) : ''),
    onDragCancel: reset,
    async onDragEnd({ active, collisions }) {
      reset()
      const hit = collisions?.[0]
      const item = tree.byId.get(String(active.id))
      if (!item || !hit) return
      if (hit.id === editorId) {
        if (item.kind === 'note') onDropNote(item, hit.data!.x, hit.data!.y)
        return
      }
      const parent = destination(tree, String(hit.id), rootPath)
      if (parent === undefined) return
      const items = outermost(group(item.id)).filter((entry) => dirname(entry.path) !== parent)
      const error = moveError(tree, parent, items)
      if (error) return onError(error)
      try {
        for (const entry of items) await move(entry.id, join(parent, basename(entry.path)))
        if (items.length) expand(parent)
      } catch (reason) {
        onError(errorMessage(reason))
      }
    },
  }
  return {
    context,
    // The dragged entry, and all that move with it.
    entry,
    moving,
    // Why they can't be dropped here.
    problem,
    // The folder that would take them. The root is ''.
    target: problem ? undefined : folder,
  }
}

/** Follows the pointer with what is being dragged. */
export function DragPreview({
  drag: { entry, moving, problem },
}: {
  drag: Pick<ReturnType<typeof useTreeDrag>, 'entry' | 'moving' | 'problem'>
}) {
  return createPortal(
    <DragOverlay dropAnimation={null} style={{ pointerEvents: 'none' }}>
      {entry && (
        <div className="fn-drag" data-invalid={!!problem || undefined}>
          {problem || (moving.length > 1 ? `${moving.length} items` : label(entry))}
        </div>
      )}
    </DragOverlay>,
    document.body,
  )
}

export function RootDrop({ active, name }: { active: boolean; name?: string }) {
  const { setNodeRef } = useDroppable({ id: rootId })
  return (
    <div ref={setNodeRef} className="fn-drop" data-target={active || undefined}>
      {name ? `Move to ${name}` : 'Move to vault root'}
    </div>
  )
}
