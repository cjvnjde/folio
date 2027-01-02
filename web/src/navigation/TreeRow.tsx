import { memo } from 'react'
import type { KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from 'react'
import { ChevronRight, NotebookText, Plus } from 'lucide-react'
import type { Entry } from '../api'
import { IconImage, type PictureSource } from '../icons/pageIcons'
import { indent } from './indent'
import { presentation } from './tree'

/** What can be done with a row. All rows share these functions, which always stay the same. */
export interface RowEvents {
  focus: (id: string) => void
  press: (event: KeyboardEvent<HTMLDivElement>, id: string) => void
  click: (event: MouseEvent, entry: Entry) => void
  auxClick?: (event: MouseEvent, entry: Entry) => void
  newNote: (folder: Entry) => void
  openNote: (id: string) => void
  drag: (id: string, event: PointerEvent<HTMLElement>) => void
}

// A large vault has thousands of rows, and most of them stay as they are when anything
// happens. So everything here has to be the same as before if it did not change.
export const TreeRow = memo(function TreeRow({
  entry,
  level,
  position,
  count,
  image,
  project,
  vault,
  open,
  hidden,
  gone,
  selected,
  picked,
  tabStop,
  context,
  target,
  dragging,
  events,
  children,
}: {
  entry: Entry
  level: number
  position: number
  count: number
  // The picture that a note has as its icon, or the project note of a folder.
  image: Entry | undefined
  // The project note of a folder.
  project: Entry | undefined
  vault: PictureSource
  open: boolean
  hidden: boolean
  // It is only there until it has folded away.
  gone: boolean
  selected: boolean
  picked: boolean
  tabStop: boolean
  context: boolean
  target: boolean
  dragging: boolean
  events: RowEvents
  children?: ReactNode
}) {
  const folder = entry.kind === 'folder'
  const { title, icon, Glyph } = presentation(entry, open, project)
  const actions = !children && folder ? (project ? 2 : 1) : 0
  return (
    <div
      role="treeitem"
      data-entry={entry.id}
      title={entry.path}
      aria-label={title}
      aria-description={hidden ? 'Hidden' : undefined}
      className="fn-item"
      inert={gone}
      data-hidden={hidden || undefined}
      data-context={context || undefined}
      data-picked={picked || undefined}
      data-target={target || undefined}
      data-dragging={dragging || undefined}
      data-actions={actions || undefined}
      tabIndex={!children && tabStop ? 0 : -1}
      aria-selected={selected}
      aria-expanded={folder ? open : undefined}
      aria-level={level}
      aria-setsize={count}
      aria-posinset={position}
      aria-haspopup="menu"
      style={indent(level)}
      onFocus={() => events.focus(entry.id)}
      onKeyDown={(event) => events.press(event, entry.id)}
      onClick={(event) => events.click(event, entry)}
      onAuxClick={(event) => events.auxClick?.(event, entry)}
      onPointerDown={(event) => {
        // Keep ordinary touch swipes available for scrolling the tree.
        if (event.pointerType === 'touch' && !(event.target as Element).closest('.fn-glyph')) return
        if (!children) events.drag(entry.id, event)
      }}
    >
      {folder ? (
        <ChevronRight className="fn-arrow" size={14} />
      ) : (
        <span className="fn-chevron-spacer" aria-hidden="true" />
      )}
      {/* Dragged to move the file, even in a drawer that follows swipes. */}
      <span className="fn-glyph" aria-hidden="true" data-base-ui-swipe-ignore="">
        {image ? (
          <IconImage key={image.id} asset={image} vault={vault} />
        ) : icon && !children ? (
          icon
        ) : (
          <Glyph size={16} />
        )}
      </span>
      {children || (
        <>
          <span className="fn-label">{title}</span>
          {folder && (
            <span className="fn-item-actions">
              <span className="fn-item-actions-inner">
                {project && (
                  <button
                    type="button"
                    className="icon fn-add fn-project"
                    aria-label={`Project note of ${title}`}
                    title="Project note"
                    tabIndex={tabStop ? 0 : -1}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation()
                      events.openNote(project.id)
                    }}
                  >
                    <NotebookText size={14} />
                  </button>
                )}
                <button
                  type="button"
                  className="icon fn-add"
                  aria-label={`New note in ${title}`}
                  title="New note"
                  tabIndex={tabStop ? 0 : -1}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation()
                    events.newNote(entry)
                  }}
                >
                  <Plus size={14} />
                </button>
              </span>
            </span>
          )}
        </>
      )}
    </div>
  )
})
