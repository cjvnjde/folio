import { useLayoutEffect, useRef, type ReactNode } from 'react'
import {
  AutoScrollActivator,
  closestCenter,
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  type Modifier,
} from '@dnd-kit/core'
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { isStill, timing } from '../ui/motion'

/** A row only moves up and down, and never leaves its list. */
const inList: Modifier = ({ transform, draggingNodeRect: row, containerNodeRect: list }) => ({
  ...transform,
  x: 0,
  y:
    row && list ? Math.max(list.top - row.top, Math.min(transform.y, list.bottom - row.bottom)) : transform.y,
})

// The library would read out IDs. Without a pointer, there are keys to sort the list: the row keeps
// the focus then, and a screen reader says where it is.
const nothing = () => undefined
const announcements = { onDragStart: nothing, onDragOver: nothing, onDragEnd: nothing, onDragCancel: nothing }

/** Lets the pointer sort the rows of a list, each a `SortableRow`. */
export function SortableRows({
  ids,
  onStart,
  onSort,
  children,
}: {
  ids: string[]
  onStart: () => void
  onSort: (ids: string[]) => void
  children: ReactNode
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[inList]}
      // By the row, which stays in the list, wherever the pointer goes.
      autoScroll={{ activator: AutoScrollActivator.DraggableRect }}
      accessibility={{ container: document.body, announcements }}
      onDragStart={onStart}
      onDragEnd={({ active, over }) => {
        if (!over || over.id === active.id) return
        onSort(arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id))))
      }}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  )
}

export interface RowProps {
  id: string
  /** It can't be dragged now, because its name is being written. */
  still: boolean
}

export function SortableRow({ id, still, children }: RowProps & { children: ReactNode }) {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({
    id,
    disabled: still,
    transition: isStill() ? null : timing,
  })
  // Let go of, it slides from there to its place.
  const row = useRef<HTMLLIElement>(null)
  const lifted = useRef<number>(undefined)
  useLayoutEffect(() => {
    const { offsetTop } = row.current!
    if (isDragging) {
      lifted.current = offsetTop + (transform?.y ?? 0)
    } else if (lifted.current !== undefined) {
      const way = lifted.current - offsetTop
      lifted.current = undefined
      if (way && !isStill())
        row.current!.animate({ translate: [`0 ${way}px`, '0 0'], zIndex: [1, 1] }, timing)
    }
  })
  return (
    <li
      ref={(element) => {
        row.current = element
        setNodeRef(element)
      }}
      data-row={id}
      data-lifted={isDragging || undefined}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      onPointerDown={(event) => {
        const target = event.target as Element
        // Keep ordinary touch swipes available for scrolling the sidebar.
        if (target.closest('.fn-add') || (event.pointerType === 'touch' && !target.closest('.fn-glyph')))
          return
        listeners?.onPointerDown(event)
      }}
    >
      {children}
    </li>
  )
}
