import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type SyntheticEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { Menu } from '@base-ui/react/menu'
import { DndContext, DragOverlay, pointerWithin, useDraggable, useDroppable } from '@dnd-kit/core'
import { Check, Ellipsis, Plus } from 'lucide-react'
import { MenuPopup } from '../ui/MenuPopup'
import { relative } from '../vault/paths'
import type { ShownGroup, ViewParts } from './DynamicView'
import { rowName } from './viewActions'
import { CardTitle, CardValues } from './ViewCard'
import { droppedAt, outsideOfTheNote, slowly, useCardSensors } from './viewDrag'
import { glideId, groupLabel, isProperty, type ViewRow } from './views'

type Props = ViewParts & { groups: ShownGroup[] }

interface Choice {
  value: string
  label: string
}

const cardIn = (box: HTMLElement, id: string) =>
  box.querySelector<HTMLElement>(`[data-glide="${CSS.escape(id)}"]`)

/** The rows on cards in columns, one for each value of a property. */
export function ViewBoard({ groups, ...view }: Props) {
  const { settings, rows, notes, actions, props, box, slideFrom } = view
  const { group, tasks } = settings
  const ticks = tasks && group === 'done'
  const [dragged, setDragged] = useState<{ row: ViewRow; from: string }>()
  // The card that waits until its note has changed, and the one that then gets the focus.
  const [moving, setMoving] = useState('')
  const moved = useRef('')
  useEffect(() => setMoving(''), [rows])
  useLayoutEffect(() => {
    if (moved.current) cardIn(box, moved.current)?.querySelector<HTMLElement>('.view-card-menu')?.focus()
    moved.current = ''
  }, [box, rows])

  const label = (value: string) => groupLabel(group, value, tasks)
  const columns = groups.map(({ value }): Choice => ({ value, label: label(value) }))
  // A value can also be taken away, even if every note has one.
  const canEmpty = !ticks && !settings.hidden.includes('')
  const choices =
    canEmpty && !columns.some(({ value }) => !value) ? [...columns, { value: '', label: label('') }] : columns
  const canMove = (row: ViewRow) => !!props.editNote && (ticks || isProperty(group, row, tasks))

  function move(row: ViewRow, from: string, to: string, rect?: DOMRect) {
    if (from === to) return
    const [old, next] = [glideId(row, group, from), glideId(row, group, to)]
    if (!rect) moved.current = next
    slideFrom(next, rect ?? cardIn(box, old)?.getBoundingClientRect())
    setMoving(rect ? old : '')
    void actions.move(row, group, from, to, notes, `Moved ${rowName(row)} to ${label(to)}`)
  }
  return (
    <DndContext
      sensors={useCardSensors()}
      collisionDetection={pointerWithin}
      accessibility={outsideOfTheNote()}
      autoScroll={slowly}
      onDragStart={({ active }) => setDragged(active.data.current as typeof dragged)}
      onDragCancel={() => setDragged(undefined)}
      onDragEnd={(event) => {
        setDragged(undefined)
        const to: unknown = event.over?.data.current?.value
        if (dragged && typeof to === 'string') move(dragged.row, dragged.from, to, droppedAt(event))
      }}
    >
      <div className="view-board view-drags">
        {(dragged ? choices : columns).map(({ value, label }) => {
          const { rows = [], count = 0 } = groups.find((one) => one.value === value) ?? {}
          return (
            <Column
              key={value}
              value={value}
              label={label}
              count={rows.length < count ? `${rows.length} of ${count}` : String(count)}
              add={
                props.createNote && !tasks && group !== 'folder' && group !== 'edited'
                  ? (name) => actions.create(name, settings, notes, value ? [[group, value]] : [])
                  : undefined
              }
            >
              {rows.map((row) => (
                <Card
                  key={row.key}
                  row={row}
                  from={value}
                  waits={moving === glideId(row, group, value)}
                  choices={canMove(row) ? choices : undefined}
                  move={move}
                  view={view}
                />
              ))}
            </Column>
          )
        })}
      </div>
      {createPortal(
        <DragOverlay dropAnimation={null} className="view-dragged">
          {dragged && (
            <div className="view-card">
              <CardTitle row={dragged.row} {...view} />
              <CardValues row={dragged.row} {...view} seen={[group]} />
            </div>
          )}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  )
}

function Column({
  value,
  label,
  count,
  add,
  children,
}: {
  value: string
  label: string
  count: string
  /** Creates a note with the value of the column. */
  add?: (name: string) => Promise<boolean>
  children: ReactNode
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `column ${value}`, data: { value } })
  return (
    <section ref={setNodeRef} className="view-column" aria-label={label} data-over={isOver || undefined}>
      <h3 className={value ? undefined : 'is-empty'}>
        <span>{label}</span>
        <span className="view-group-count">{count}</span>
      </h3>
      <ul>{children}</ul>
      {add && <NewNote label={label} add={add} />}
    </section>
  )
}

const stop = (event: SyntheticEvent) => event.stopPropagation()

/** A click on a card opens its note, unless it was for something on the card. */
export const opensNote =
  (row: ViewRow, { doc, onLink }: ViewParts['props']) =>
  (event: MouseEvent) => {
    event.stopPropagation()
    if ((event.target as Element).closest('button, input')) return
    if (window.getSelection()?.isCollapsed !== false)
      onLink(relative(doc.path, row.entry.path), false, doc.path)
  }

function Card({
  row,
  from,
  waits,
  choices,
  move,
  view,
}: {
  row: ViewRow
  from: string
  waits: boolean
  /** The columns that it can move to, or nothing if it has to stay. */
  choices?: Choice[]
  move: (row: ViewRow, from: string, to: string) => void
  view: ViewParts
}) {
  const id = glideId(row, view.settings.group, from)
  const { setNodeRef, listeners, isDragging } = useDraggable({ id, data: { row, from }, disabled: !choices })
  return (
    <li
      ref={setNodeRef}
      {...listeners}
      className="view-card"
      data-glide={id}
      data-dragging={isDragging || undefined}
      style={waits ? { visibility: 'hidden' } : undefined}
      onClick={opensNote(row, view.props)}
    >
      <CardTitle row={row} {...view} />
      {choices && (
        // In React, the menu is inside of the card. What happens in it is not for the card.
        <span onClick={stop} onMouseDown={stop} onTouchStart={stop}>
          <Menu.Root modal={false}>
            <Menu.Trigger className="icon view-card-menu" aria-label={`Move ${rowName(row)}`} title="Move">
              <Ellipsis />
            </Menu.Trigger>
            <MenuPopup layer="folio-view-layer" align="end">
              <Menu.RadioGroup value={from} onValueChange={(to: string) => move(row, from, to)}>
                <Menu.GroupLabel className="view-menu-label">Move to</Menu.GroupLabel>
                {choices.map(({ value, label }) => (
                  <Menu.RadioItem key={value} value={value} closeOnClick>
                    {label}
                    <Menu.RadioItemIndicator>
                      <Check />
                    </Menu.RadioItemIndicator>
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </MenuPopup>
          </Menu.Root>
        </span>
      )}
      <CardValues row={row} {...view} seen={[view.settings.group]} />
    </li>
  )
}

/** A button that becomes a field for the name of a new note. */
export function NewNote({ label, add }: { label: string; add: (name: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  if (!open)
    return (
      <button
        ref={button}
        type="button"
        className="view-new"
        aria-label={`New note in ${label}`}
        onClick={() => setOpen(true)}
      >
        <Plus /> New note
      </button>
    )
  return (
    <input
      autoFocus
      className="view-new-name"
      aria-label={`Name of the new note in ${label}`}
      placeholder="Name"
      autoComplete="off"
      onBlur={(event) => !event.currentTarget.value.trim() && setOpen(false)}
      onKeyDown={async (event) => {
        const { currentTarget: field, key } = event
        if (key === 'Escape') setOpen(false)
        else if (key !== 'Enter' || event.nativeEvent.isComposing || !field.value.trim()) return
        else if (await add(field.value)) field.value = ''
        event.preventDefault()
      }}
    />
  )
}
