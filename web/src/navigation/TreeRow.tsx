import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import { useDraggable, useDroppable } from '@dnd-kit/core'
import { useCombinedRefs } from '@dnd-kit/utilities'
import { ChevronRight, Plus } from 'lucide-react'
import { presentation, type Row } from './tree'

/** How far a level of the tree is set in. */
export function indent(level: number) {
  return { paddingInlineStart: `min(${7 + 20 * (level - 1)}px, 48%)` }
}

export function TreeRow({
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
  onClick,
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
  onClick: (event: MouseEvent) => void
  newNote: () => void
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
      onClick={onClick}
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
                newNote()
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
