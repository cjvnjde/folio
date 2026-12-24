import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Popover } from '@base-ui/react/popover'
import { DndContext, DragOverlay, pointerWithin, useDraggable, useDroppable } from '@dnd-kit/core'
import dayjs, { type Dayjs } from 'dayjs'
import { CalendarClock, ChevronLeft, ChevronRight } from 'lucide-react'
import { BackCloses } from '../ui/BackCloses'
import { dayName, dayOf, daysAround, format, onDay, timeIn } from './calendar'
import type { ViewParts } from './DynamicView'
import { NewNote } from './NewNote'
import { ValueEditor } from './ValueEditor'
import { rowName } from './viewActions'
import { CardTitle, CardValues, opensNote, stop } from './ViewCard'
import { abovePointer, droppedAt, outsideOfTheNote, useCardSensors } from './viewDrag'
import { countLabel, isProperty, typeOf, type ViewRow } from './views'

const key = (day: Dayjs) => day.format('YYYY-MM-DD')

// The day that somebody looks at. The note forgets a view that is scrolled away.
const places = new Map<string, string>()

/** How many notes a day has room for. */
const ROOM = 3

/** A month with the rows on their days. */
export function ViewCalendar({
  children,
  ...view
}: ViewParts & { children: (summary: string) => ReactNode }) {
  const { settings, rows, notes, props, actions, box, slideFrom } = view
  const { date, tasks, folder, limit } = settings
  const place = `${props.doc.id} ${folder} ${date} ${tasks}`
  const today = key(dayjs())
  const [day, setDay] = useState(() => places.get(place) ?? today)
  const [open, setOpen] = useState<string>()
  // From the list of a day, a small chip is dragged in place of the card.
  const [dragged, setDragged] = useState<{ row: ViewRow; listed?: boolean }>()
  const [moving, setMoving] = useState('')
  useEffect(() => setMoving(''), [rows])
  const compact = useCompact(box)
  const grid = useRef<HTMLDivElement>(null)

  const month = dayjs(day)
  const days = daysAround(month)
  const [first, last] = [key(days[0]), key(days.at(-1)!)]
  const dated = rows.map((row) => ({ row, day: dayOf(row, date) })).filter((one) => one.day)
  const visible = dated.filter((one) => one.day! >= first && one.day! <= last).slice(0, limit)
  const shown = new Map<string, ViewRow[]>()
  for (const { row, day } of visible) shown.set(day!, [...(shown.get(day!) ?? []), row])
  /** The rows of a day, by their time. */
  const rowsOf = (day: string) =>
    (shown.get(day) ?? []).toSorted((a, b) =>
      timeIn(a.data.get(date)!).localeCompare(timeIn(b.data.get(date)!)),
    )
  const canMove = (row: ViewRow) => !!props.editNote && isProperty(date, row, tasks)

  function look(next: string) {
    places.set(place, next)
    setDay(next)
  }
  function move(row: ViewRow, to: string, rect?: DOMRect) {
    const value = row.data.get(date)!
    if (dayOf(row, date) === to) return
    slideFrom(row.key, rect)
    setMoving(row.key)
    const type = typeOf(notes, date, row)
    void actions.setValue(
      row,
      date,
      { type, value: onDay(value, to) },
      `Moved ${rowName(row)} to ${dayName(to)}`,
    )
  }
  // The arrow keys go from day to day, also into the next month.
  function press(event: KeyboardEvent<HTMLElement>) {
    const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key]
    const from = (event.target as HTMLElement).dataset.day
    if (!steps || !from || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
    event.preventDefault()
    look(key(dayjs(from).add(steps, 'day')))
    focused.current = true
  }
  const focused = useRef(false)
  useEffect(() => {
    if (focused.current) grid.current?.querySelector<HTMLElement>(`[data-day="${day}"]`)?.focus()
    focused.current = false
  }, [day])

  const list = (day: string) => (
    <DayList
      rows={rowsOf(day)}
      view={view}
      canMove={canMove}
      moving={moving}
      add={
        props.createNote && !tasks && date !== 'edited'
          ? (name) => actions.create(name, settings, notes, [[date, { type: 'Date', value: day }]])
          : undefined
      }
      where={`on ${dayName(day)}`}
    />
  )
  const inMonth = (all: typeof dated) => all.filter((one) => one.day!.startsWith(day.slice(0, 7))).length
  const total = inMonth(dated)
  const summary = [
    countLabel(total, tasks, inMonth(visible)),
    dated.length > total && `${dated.length - total} in other months`,
    rows.length > dated.length && `${rows.length - dated.length} without a date`,
  ]
  return (
    <DndContext
      sensors={useCardSensors()}
      collisionDetection={pointerWithin}
      accessibility={outsideOfTheNote()}
      onDragStart={({ active }) => setDragged(active.data.current as typeof dragged)}
      onDragCancel={() => setDragged(undefined)}
      onDragEnd={(event) => {
        setDragged(undefined)
        setOpen(undefined)
        if (dragged && event.over) move(dragged.row, String(event.over.id), droppedAt(event))
      }}
    >
      <div className="view-calendar view-drags" data-compact={compact || undefined}>
        <header>
          <button type="button" onClick={() => look(today)}>
            Today
          </button>
          <button
            type="button"
            className="icon"
            aria-label="Previous month"
            title="Previous month"
            onClick={() => look(key(month.startOf('month').subtract(1, 'month')))}
          >
            <ChevronLeft />
          </button>
          <button
            type="button"
            className="icon"
            aria-label="Next month"
            title="Next month"
            onClick={() => look(key(month.startOf('month').add(1, 'month')))}
          >
            <ChevronRight />
          </button>
          <h3 aria-live="polite">{format(month, { month: 'long', year: 'numeric' })}</h3>
        </header>
        <div className="view-weekdays" aria-hidden="true">
          {days.slice(0, 7).map((one) => (
            <span key={one.day()}>{format(one, { weekday: compact ? 'narrow' : 'short' })}</span>
          ))}
        </div>
        <div className="view-days" ref={grid} key={day.slice(0, 7)} onKeyDown={press}>
          {days.map((one) => {
            const id = key(one)
            return (
              <Day
                key={id}
                day={one}
                id={id}
                rows={rowsOf(id)}
                look={{
                  outside: !one.isSame(month, 'month'),
                  today: id === today,
                  chosen: compact && id === day,
                  first: id === day,
                }}
                compact={compact}
                date={date}
                canMove={canMove}
                moving={moving}
                view={view}
                onOpen={() => (compact ? look(id) : setOpen(id))}
              />
            )
          })}
        </div>
      </div>
      {compact && (
        <section className="view-day-list view-drags">
          <h3>{format(month, { weekday: 'long', day: 'numeric', month: 'long' })}</h3>
          {list(day)}
        </section>
      )}
      {children(summary.filter(Boolean).join(' · '))}
      {!compact && (
        <Popover.Root open={!!open} onOpenChange={(open) => open || setOpen(undefined)}>
          <Popover.Portal>
            <Popover.Positioner
              className="folio-view-layer"
              anchor={() => grid.current?.querySelector(`[data-day="${open}"]`) ?? null}
              align="start"
              sideOffset={6}
              collisionPadding={8}
            >
              <Popover.Popup className="menu view-menu view-day-list" onClick={stop}>
                {open && (
                  <>
                    <Popover.Title render={<h3 />}>
                      {format(dayjs(open), { weekday: 'long', day: 'numeric', month: 'long' })}
                    </Popover.Title>
                    {list(open)}
                  </>
                )}
                <BackCloses />
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      )}
      {createPortal(
        <DragOverlay
          dropAnimation={null}
          className="view-dragged"
          modifiers={dragged?.listed ? [abovePointer] : undefined}
        >
          {dragged && (
            <div className="view-chip">
              <CardTitle row={dragged.row} {...view} />
            </div>
          )}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  )
}

/** Whether there is too little room for names in the days. */
function useCompact(box: HTMLElement) {
  // A view that is not in the note yet has no width.
  const [compact, setCompact] = useState(() => (box.clientWidth || innerWidth) < 560)
  useEffect(() => {
    const observer = new ResizeObserver(() => box.clientWidth && setCompact(box.clientWidth < 560))
    observer.observe(box)
    return () => observer.disconnect()
  }, [box])
  return compact
}

function Day({
  day,
  id,
  rows,
  look,
  compact,
  date,
  canMove,
  moving,
  view,
  onOpen,
}: {
  day: Dayjs
  id: string
  rows: ViewRow[]
  look: { outside: boolean; today: boolean; chosen: boolean; first: boolean }
  compact: boolean
  date: string
  canMove: (row: ViewRow) => boolean
  moving: string
  view: ViewParts
  onOpen: () => void
}) {
  const { setNodeRef, isOver } = useDroppable({ id })
  const count = rows.length
  // One more name takes no more room than a line that says so.
  const visible = compact ? [] : rows.slice(0, count > ROOM + 1 ? ROOM : ROOM + 1)
  return (
    <div
      ref={setNodeRef}
      className="view-day-cell"
      data-over={isOver || undefined}
      data-outside={look.outside || undefined}
      data-today={look.today || undefined}
      data-chosen={look.chosen || undefined}
      onClick={(event) => {
        event.stopPropagation()
        onOpen()
      }}
    >
      <button
        type="button"
        className="view-day-number"
        data-day={id}
        tabIndex={look.first ? 0 : -1}
        aria-label={`${dayName(id)}, ${count || 'no'} ${count === 1 ? 'entry' : 'entries'}`}
        aria-current={look.today ? 'date' : undefined}
        aria-pressed={compact ? look.chosen : undefined}
      >
        {day.date()}
      </button>
      {visible.map((row) => (
        <Chip
          key={row.key}
          row={row}
          date={date}
          movable={canMove(row)}
          waits={moving === row.key}
          view={view}
        />
      ))}
      {!compact && count > visible.length && <span className="view-more">{count - visible.length} more</span>}
      {compact && count > 0 && (
        <span className="view-marks">
          {rows.slice(0, 3).map((row) => (
            <i key={row.key} />
          ))}
        </span>
      )}
    </div>
  )
}

function Chip({
  row,
  date,
  movable,
  waits,
  view,
}: {
  row: ViewRow
  date: string
  movable: boolean
  waits: boolean
  view: ViewParts
}) {
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: row.key,
    data: { row },
    disabled: !movable,
  })
  const time = timeIn(row.data.get(date)!)
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      className="view-chip"
      data-glide={row.key}
      data-dragging={isDragging || undefined}
      data-done={row.task?.done || undefined}
      style={waits ? { visibility: 'hidden' } : undefined}
      title={rowName(row).slice(1, -1)}
      onClick={opensNote(row, view.props)}
    >
      {time && date !== 'edited' && <time>{time}</time>}
      <CardTitle row={row} {...view} />
    </div>
  )
}

/** The notes of one day, with a way to change the date, and to add one. */
function DayList({
  rows,
  view,
  canMove,
  moving,
  add,
  where,
}: {
  rows: ViewRow[]
  view: ViewParts
  canMove: (row: ViewRow) => boolean
  moving: string
  add?: (name: string) => Promise<boolean>
  where: string
}) {
  const [edited, setEdited] = useState<{ row: ViewRow; cell: HTMLElement }>()
  const { settings, notes, actions } = view
  return (
    <>
      <ul>
        {rows.map((row) => (
          <DayCard
            key={row.key}
            row={row}
            movable={canMove(row)}
            waits={moving === row.key}
            view={view}
            onEdit={(cell) => setEdited({ row, cell })}
          />
        ))}
      </ul>
      {!rows.length && !add && <p>No {settings.tasks ? 'tasks' : 'notes'}</p>}
      {add && <NewNote key={where} where={where} add={add} />}
      {edited && (
        <ValueEditor
          {...edited}
          name={settings.date}
          notes={notes}
          tasks={settings.tasks}
          onClose={(value) => {
            setEdited(undefined)
            if (value) void actions.setValue(edited.row, settings.date, value)
          }}
        />
      )}
    </>
  )
}

function DayCard({
  row,
  movable,
  waits,
  view,
  onEdit,
}: {
  row: ViewRow
  movable: boolean
  waits: boolean
  view: ViewParts
  onEdit: (button: HTMLElement) => void
}) {
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: `list ${row.key}`,
    data: { row, listed: true },
    disabled: !movable,
  })
  return (
    <li
      ref={setNodeRef}
      {...listeners}
      className="view-card"
      data-glide={row.key}
      data-dragging={isDragging || undefined}
      style={waits ? { visibility: 'hidden' } : undefined}
      onClick={opensNote(row, view.props)}
    >
      <CardTitle row={row} {...view} />
      {movable && (
        <button
          type="button"
          className="icon view-card-menu"
          aria-label={`Change the date of ${rowName(row)}`}
          title="Change the date"
          onMouseDown={stop}
          onTouchStart={stop}
          onClick={(event) => onEdit(event.currentTarget)}
        >
          <CalendarClock />
        </button>
      )}
      <CardValues
        row={row}
        {...view}
        seen={timeIn(row.data.get(view.settings.date)!) ? [] : [view.settings.date]}
      />
    </li>
  )
}
