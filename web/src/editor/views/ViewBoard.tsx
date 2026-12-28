import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Menu } from '@base-ui/react/menu'
import { DndContext, DragOverlay, useDraggable, useDroppable } from '@dnd-kit/core'
import { useCombinedRefs } from '@dnd-kit/utilities'
import { Ellipsis } from 'lucide-react'
import { errorMessage } from '../../lib/errors'
import { MenuChoice, MenuPopup, MenuRoot } from '../../ui/MenuPopup'
import { moved } from '../parts/OrderedList'
import type { ShownGroup, ViewParts } from './DynamicView'
import { rowName } from './viewActions'
import { NewNote } from './NewNote'
import { CardTitle, CardValues, opensNote, stop } from './ViewCard'
import { landing, sideways, slowly, useCarried, type Carried, type CarriedColumn } from './viewDrag'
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
  const { grid, carried, dragging, carry, context } = useCarried<Carried | CarriedColumn>(rows)
  const card = carried && 'row' in carried ? carried : undefined
  const column = carried && 'column' in carried ? carried : undefined
  // One more column is there while a card is dragged. The others keep their width, so that nothing moves.
  const [width, setWidth] = useState(0)
  // The card that gets the focus when its note has changed.
  const sent = useRef('')
  useLayoutEffect(() => {
    if (sent.current) cardIn(box, sent.current)?.querySelector<HTMLElement>('.view-card-menu')?.focus()
    sent.current = ''
  }, [box, rows])

  const label = (value: string) => groupLabel(group, value, tasks)
  const named = groups.map(({ value }): Choice => ({ value, label: label(value) }))
  // An empty board has a place for the first card.
  const columns = named.length ? named : [{ value: '', label: label('') }]
  const placeOf = (column: string) => columns.findIndex(({ value }) => value === column)
  // A value can also be taken away, even if every note has one.
  const canEmpty = !ticks && !settings.hidden.includes('')
  const choices =
    canEmpty && !columns.some(({ value }) => !value) ? [...columns, { value: '', label: label('') }] : columns
  // The one that a card brings stays with it.
  const withCard = card && (dragging || !columns.some(({ value }) => value === card.to)) ? choices : columns
  const shown = column ? arranged(column) : withCard
  const canArrange = !!keep && columns.length > 1
  const canMove = (row: ViewRow) => !!props.editNote && (ticks || isProperty(group, row, tasks))

  /** The columns with one of them in another place. */
  function arranged({ column, place }: CarriedColumn) {
    const from = placeOf(column)
    // Its last note can have changed elsewhere meanwhile.
    return from < 0 ? columns : moved(columns, from, place)
  }
  /** Writes down where a column was let go. */
  function arrange(column: CarriedColumn) {
    const values = arranged(column).map(({ value }) => value)
    try {
      keep!({ order: orderOf(values, column.place, settings) }, true)
    } catch (error) {
      carry()
      props.onError?.(errorMessage(error))
    }
  }

  // A column stays when its last card leaves, so that one can come back.
  function keepColumn(value: string) {
    const values = groups.map((one) => one.value)
    keep?.({ order: orderOf(values, values.indexOf(value), settings) })
  }
  /** The cards of a column, with the one that is dragged where it would go. */
  function cardsOf(value: string, rows: ViewRow[]) {
    if (!card || card.from === card.to) return rows
    if (value === card.from) return rows.filter(({ key }) => key !== card.row.key)
    return value === card.to ? withRow({ value, rows }, card.row, view.rows, settings) : rows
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
    sent.current = glideId(row, group, to)
    slideFrom(sent.current, cardIn(box, glideId(row, group, from))?.getBoundingClientRect())
    move(row, from, to)
  }
  /** Draws a column, or the one that is lifted, as far down as the board was scrolled. */
  function draw({ value, label }: Choice, lifted?: number) {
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
        movable={canArrange}
        lifted={lifted}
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
            dragged={card?.to === value && card.row.key === row.key ? card.id : undefined}
            choices={canMove(row) ? choices : undefined}
            move={send}
            view={view}
          />
        ))}
      </Column>
    )
  }
  return (
    <DndContext
      {...context}
      autoScroll={column ? sideways : slowly}
      onDragStart={({ active }) => {
        const id = String(active.id)
        const data = active.data.current as { column: string } | { row: ViewRow; from: string }
        if ('column' in data) {
          const { column } = data
          return carry({ id, column, place: placeOf(column), scrolled: grid.current!.scrollTop })
        }
        setWidth(box.querySelector('.view-column')!.getBoundingClientRect().width)
        carry({ id, row: data.row, from: data.from, to: data.from })
      }}
      onDragOver={({ over, collisions }) => {
        if (column) {
          const place: number = collisions?.[0]?.data?.place ?? column.place
          if (column.place !== place) carry({ ...column, place })
        } else if (card) {
          const to: string = over?.data.current?.value ?? card.from
          if (card.to !== to) carry({ ...card, to })
        }
      }}
      onDragCancel={() => carry()}
      onDragEnd={({ over }) => {
        if (column && column.place !== placeOf(column.column)) {
          carry({ ...column, rows })
          return arrange(column)
        }
        const to: unknown = over?.data.current?.value
        if (!card || typeof to !== 'string' || to === card.from) return carry()
        carry({ ...card, to, rows })
        move(card.row, card.from, to)
      }}
    >
      <div
        ref={grid}
        className="view-board view-drags"
        data-dragging={dragging || undefined}
        style={dragging && card && choices !== columns ? { gridAutoColumns: width } : undefined}
      >
        {shown.map((one) => draw(one))}
      </div>
      {createPortal(
        <DragOverlay dropAnimation={landing()} className="view-dragged">
          {card && (
            <div>
              <div className="view-card">
                <CardTitle row={card.row} {...view} />
                <CardValues row={card.row} {...view} seen={[group]} />
              </div>
            </div>
          )}
          {column && (
            <div>{draw({ value: column.column, label: label(column.column) }, column.scrolled)}</div>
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
  movable,
  lifted,
  add,
  children,
}: {
  value: string
  label: string
  count: string
  /** Whether its name can be dragged to put it in another place. */
  movable: boolean
  /** For the one below the pointer: how far down its cards are scrolled. */
  lifted?: number
  /** Creates a note with the value of the column. */
  add?: (name: string) => Promise<boolean>
  children: ReactNode
}) {
  const { setNodeRef: setTarget, isOver } = useDroppable({ id: `column ${value}`, data: { value } })
  const {
    setNodeRef: setSource,
    listeners,
    isDragging,
  } = useDraggable({ id: `name ${value}`, data: { column: value }, disabled: !movable })
  const scroll = useCallback(
    (node: HTMLElement | null) => {
      if (node && lifted) node.scrollTop = lifted
    },
    [lifted],
  )
  return (
    <section
      ref={useCombinedRefs(scroll, setTarget, setSource)}
      className="view-column"
      aria-label={label}
      data-over={isOver || undefined}
      data-dragging={isDragging || undefined}
    >
      <h3 {...listeners} className={value ? undefined : 'is-empty'} data-movable={movable || undefined}>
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
          <MenuRoot>
            <Menu.Trigger className="icon view-card-menu" aria-label={`Move ${rowName(row)}`} title="Move">
              <Ellipsis />
            </Menu.Trigger>
            <MenuPopup layer="folio-view-layer" align="end">
              <Menu.RadioGroup value={from} onValueChange={(to: string) => move(row, from, to)}>
                <Menu.GroupLabel className="view-menu-label">Move to</Menu.GroupLabel>
                {choices.map(({ value, label }) => (
                  <MenuChoice key={value} value={value}>
                    {label}
                  </MenuChoice>
                ))}
              </Menu.RadioGroup>
            </MenuPopup>
          </MenuRoot>
        </span>
      )}
      <CardValues row={row} {...view} seen={[view.settings.group]} />
    </li>
  )
}
