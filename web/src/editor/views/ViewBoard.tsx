import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Menu } from '@base-ui/react/menu'
import { DndContext, DragOverlay, useDraggable, useDroppable } from '@dnd-kit/core'
import { Check, Ellipsis } from 'lucide-react'
import { MenuPopup } from '../../ui/MenuPopup'
import type { ShownGroup, ViewParts } from './DynamicView'
import { rowName } from './viewActions'
import { NewNote } from './NewNote'
import { CardTitle, CardValues, opensNote, stop } from './ViewCard'
import { landing, slowly, useCarried } from './viewDrag'
import { glideId, groupLabel, isProperty, typeFor, typeOf, withRow, type ViewRow } from './views'
import { orderOf } from './viewSettings'

type Props = ViewParts & { groups: ShownGroup[] }

interface Choice {
  value: string
  label: string
}

const cardIn = (box: HTMLElement, id: string) =>
  box.querySelector<HTMLElement>(`[data-glide="${CSS.escape(id)}"]`)

/** The rows on cards in columns, one for each value of a property. */
export function ViewBoard({ groups, ...view }: Props) {
  const { settings, rows, notes, actions, keep, props, box, slideFrom } = view
  const { group, tasks } = settings
  const ticks = tasks && group === 'done'
  const { grid, carried, dragging, carry, context } = useCarried(rows)
  // One more column is there while a card is dragged. The others keep their width, so that nothing moves.
  const [width, setWidth] = useState(0)
  // The card that gets the focus when its note has changed.
  const moved = useRef('')
  useLayoutEffect(() => {
    if (moved.current) cardIn(box, moved.current)?.querySelector<HTMLElement>('.view-card-menu')?.focus()
    moved.current = ''
  }, [box, rows])

  const label = (value: string) => groupLabel(group, value, tasks)
  const named = groups.map(({ value }): Choice => ({ value, label: label(value) }))
  // An empty board has a place for the first card.
  const columns = named.length ? named : [{ value: '', label: label('') }]
  // A value can also be taken away, even if every note has one.
  const canEmpty = !ticks && !settings.hidden.includes('')
  const choices =
    canEmpty && !columns.some(({ value }) => !value) ? [...columns, { value: '', label: label('') }] : columns
  // The one that a card brings stays with it.
  const shown =
    dragging || (carried && !columns.some(({ value }) => value === carried.to)) ? choices : columns
  const canMove = (row: ViewRow) => !!props.editNote && (ticks || isProperty(group, row, tasks))

  // A column stays when its last card leaves, so that one can come back.
  function keepColumn(value: string) {
    const { order } = settings
    const shown = groups.map((one) => one.value).filter((one) => one || order.includes(''))
    keep?.({ order: orderOf(shown, shown.indexOf(value), settings) })
  }
  /** The cards of a column, with the one that is dragged where it would go. */
  function cardsOf(value: string, rows: ViewRow[]) {
    if (!carried || carried.from === carried.to) return rows
    if (value === carried.from) return rows.filter(({ key }) => key !== carried.row.key)
    return value === carried.to ? withRow({ value, rows }, carried.row, view.rows, settings) : rows
  }
  function move(row: ViewRow, from: string, to: string) {
    // Those of checkboxes stay anyway, and the one without a value is there for each card that moves.
    const empties =
      from &&
      groups.find(({ value }) => value === from)?.count === 1 &&
      !settings.order.includes(from) &&
      typeOf(notes, group, row) !== 'Checkbox'
    const title = `Moved ${rowName(row)} to ${label(to)}`
    void actions.move(row, group, from, to, notes, title, () => empties && keepColumn(from))
  }
  /** Moves a card that is not dragged: it slides once its note has changed. */
  function send(row: ViewRow, from: string, to: string) {
    if (from === to) return
    moved.current = glideId(row, group, to)
    slideFrom(moved.current, cardIn(box, glideId(row, group, from))?.getBoundingClientRect())
    move(row, from, to)
  }
  return (
    <DndContext
      {...context}
      autoScroll={slowly}
      onDragStart={({ active }) => {
        setWidth(box.querySelector('.view-column')!.getBoundingClientRect().width)
        const { row, from } = active.data.current as { row: ViewRow; from: string }
        carry({ id: String(active.id), row, from, to: from })
      }}
      onDragOver={({ over }) => {
        const to: string = over?.data.current?.value ?? carried?.from
        if (carried && carried.to !== to) carry({ ...carried, to })
      }}
      onDragCancel={() => carry()}
      onDragEnd={({ over }) => {
        const to: unknown = over?.data.current?.value
        if (!carried || typeof to !== 'string' || to === carried.from) return carry()
        carry({ ...carried, to, rows })
        move(carried.row, carried.from, to)
      }}
    >
      <div
        ref={grid}
        className="view-board view-drags"
        data-dragging={dragging || undefined}
        style={dragging && choices !== columns ? { gridAutoColumns: width } : undefined}
      >
        {shown.map(({ value, label }) => {
          const { rows = [], count: all = 0 } = groups.find((one) => one.value === value) ?? {}
          const cards = cardsOf(value, rows)
          // A number that changes with each card that passes by would only distract.
          const { length } = dragging ? rows : cards
          const count = all + length - rows.length
          return (
            <Column
              key={value}
              value={value}
              label={label}
              count={length < count ? `${length} of ${count}` : String(count)}
              add={
                props.createNote && !tasks && group !== 'folder' && group !== 'edited'
                  ? (name) =>
                      actions.create(
                        name,
                        settings,
                        notes,
                        value ? [[group, { type: typeFor(notes, group, value), value }]] : [],
                      )
                  : undefined
              }
            >
              {cards.map((row) => (
                <Card
                  key={row.key}
                  row={row}
                  from={value}
                  dragged={carried?.to === value && carried.row.key === row.key ? carried.id : undefined}
                  choices={canMove(row) ? choices : undefined}
                  move={send}
                  view={view}
                />
              ))}
            </Column>
          )
        })}
      </div>
      {createPortal(
        <DragOverlay dropAnimation={landing()} className="view-dragged">
          {carried && (
            <div>
              <div className="view-card">
                <CardTitle row={carried.row} {...view} />
                <CardValues row={carried.row} {...view} seen={[group]} />
              </div>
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
      {add && <NewNote where={`in ${label}`} add={add} />}
    </section>
  )
}

function Card({
  row,
  from,
  dragged,
  choices,
  move,
  view,
}: {
  row: ViewRow
  from: string
  /** What the drag library calls it while it is dragged. It can be in another column than at the start. */
  dragged?: string
  /** The columns that it can move to, or nothing if it has to stay. */
  choices?: Choice[]
  move: (row: ViewRow, from: string, to: string) => void
  view: ViewParts
}) {
  const id = glideId(row, view.settings.group, from)
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: dragged ?? id,
    data: { row, from },
    disabled: !choices,
  })
  return (
    <li
      ref={setNodeRef}
      {...listeners}
      className="view-card"
      data-glide={id}
      data-dragging={isDragging || undefined}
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
