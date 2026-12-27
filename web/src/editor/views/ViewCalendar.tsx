import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { Popover } from '@base-ui/react/popover'
import { DndContext, DragOverlay, useDraggable, useDroppable } from '@dnd-kit/core'
import dayjs, { type Dayjs } from 'dayjs'
import { CalendarClock, ChevronLeft, ChevronRight } from 'lucide-react'
import { BackCloses } from '../../ui/BackCloses'
import { dayName, dayOf, daysAround, entries, format, onDay, timeIn, timeOf } from './calendar'
import type { ViewParts } from './DynamicView'
import { MonthPicker } from './MonthPicker'
import { NewNote } from './NewNote'
import { ValueEditor } from './ValueEditor'
import { rowName } from './viewActions'
import { CardTitle, CardValues, opensNote, stop } from './ViewCard'
import { abovePointer, landing, useCarried, type Carried } from './viewDrag'
import { countLabel, isProperty, typeOf, type ViewRow } from './views'
import { ofNote } from './viewSettings'

const key = (day: Dayjs) => day.format('YYYY-MM-DD')

// The day that somebody looks at, if it is not today. The note forgets a view that is scrolled away.
const places = new Map<string, string>()

/** How many notes a day has room for. */
const ROOM = 3

/** A month with the rows on their days. */
export function ViewCalendar({
  children,
  ...view
}: ViewParts & { children: (summary: string) => ReactNode }) {
  const { settings, rows, notes, props, actions, box } = view
  const { date, tasks, folder, limit } = settings
  const place = `${props.doc.id} ${folder} ${date} ${tasks}`
  const today = useToday()
  const [seen, setSeen] = useState(() => places.get(place))
  const day = seen ?? today
  const [open, setOpen] = useState(false)
  // The day with the list. It stays there while the list closes.
  const [listDay, setListDay] = useState(today)
  const { grid, carried, dragging, carry, context } = useCarried(rows)
  // From the list of a day, a small chip is dragged in place of the card.
  const [listed, setListed] = useState(false)
  // Nobody can open a day of a PDF, so that has all names.
  const compact = useCompact(box) && !props.wait
  // The list of a day is below the month then. It doesn't come back with the room.
  if (compact && open) setOpen(false)

  const month = dayjs(day)
  const days = daysAround(month)
  const [first, last] = [key(days[0]), key(days.at(-1)!)]
  const dated = rows.map((row) => ({ row, day: dayOf(row, date) })).filter((one) => one.day)
  const visible = dated.filter((one) => one.day! >= first && one.day! <= last).slice(0, limit)
  /** The rows of a day, by their time. What is dragged is where it would go, unless it is `still`. */
  const rowsOf = (id: string, still = false) =>
    visible
      .filter(({ row, day }) => (!still && row.key === carried?.row.key ? carried.to : day) === id)
      .map(({ row }) => row)
      .toSorted((a, b) => timeOf(a, date).localeCompare(timeOf(b, date)))
  const canMove = (row: ViewRow) => !!props.editNote && isProperty(date, row, tasks)

  /** Goes to a day, or to today without one, which is another day tomorrow. */
  function look(next?: string) {
    if (next) places.set(place, next)
    else places.delete(place)
    setSeen(next)
  }
  const numberOf = (day: string) => grid.current?.querySelector<HTMLElement>(`[data-day="${day}"]`) ?? null
  function move(row: ViewRow, to: string) {
    const value = row.data.get(date)!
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
    const next = key(dayjs(from).add(steps, 'day'))
    // The day can be in a month that is not there yet.
    flushSync(() => look(next))
    numberOf(next)?.focus()
  }

  const list = (day: string) => (
    <DayList
      // The list of a day keeps what is dragged out of it until that is on another day.
      rows={rowsOf(day, dragging)}
      view={view}
      canMove={canMove}
      add={
        props.createNote && !tasks && ofNote(date) && date !== 'edited'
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
      {...context}
      onDragStart={({ active }) => {
        const { row, listed } = active.data.current as { row: ViewRow; listed?: boolean }
        const from = dayOf(row, date)!
        setListed(!!listed)
        carry({ id: String(active.id), row, from, to: from })
      }}
      onDragOver={({ over }) => {
        const to = over ? String(over.id) : carried?.from
        if (carried && to && carried.to !== to) carry({ ...carried, to })
      }}
      onDragCancel={() => carry()}
      onDragEnd={({ over }) => {
        const to = over && String(over.id)
        if (!carried || !to || to === carried.from) return carry()
        setOpen(false)
        carry({ ...carried, to, rows })
        move(carried.row, to)
      }}
    >
      <div className="view-calendar view-drags" data-compact={compact || undefined}>
        <header>
          <button type="button" onClick={() => look()}>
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
          <h3 aria-live="polite">
            {props.wait ? (
              format(month, { month: 'long', year: 'numeric' })
            ) : (
              <MonthPicker
                month={month}
                days={dated.map((one) => one.day!)}
                onPick={(one) => look(key(one))}
              />
            )}
          </h3>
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
                carried={carried?.to === id ? carried : undefined}
                view={view}
                onOpen={() => {
                  if (compact) return look(id)
                  // A second click closes the list again.
                  setOpen(!open || id !== listDay)
                  setListDay(id)
                }}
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
        <Popover.Root
          open={open}
          onOpenChange={(_, { reason, event }) => {
            // The day itself opens and closes its list.
            const own = numberOf(listDay)?.parentElement?.contains(event.target as Node)
            if (reason !== 'outside-press' || !own) setOpen(false)
          }}
        >
          <Popover.Portal>
            <Popover.Positioner
              // It only looks for its place once, so each day has a list of its own.
              key={listDay}
              className="folio-view-layer"
              anchor={() => numberOf(listDay)}
              align="start"
              sideOffset={6}
              collisionPadding={8}
            >
              <Popover.Popup className="menu view-menu view-day-list" onClick={stop}>
                <Popover.Title render={<h3 />}>
                  {format(dayjs(listDay), { weekday: 'long', day: 'numeric', month: 'long' })}
                </Popover.Title>
                {list(listDay)}
                <BackCloses />
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      )}
      {createPortal(
        <DragOverlay
          dropAnimation={landing()}
          className="view-dragged"
          modifiers={listed ? [abovePointer] : undefined}
        >
          {carried && (
            <div>
              <div className="view-chip" data-listed={listed || undefined}>
                <ChipText row={carried.row} date={date} view={view} />
              </div>
            </div>
          )}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  )
}

/** Today, also when the calendar stays open for longer than that. */
function useToday() {
  const [today, setToday] = useState(() => key(dayjs()))
  useEffect(() => {
    const check = () => setToday(key(dayjs()))
    // A timer until midnight would be late after the computer slept.
    const timer = setInterval(check, 60_000)
    document.addEventListener('visibilitychange', check)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [])
  return today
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
  carried,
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
  /** What is dragged, if this is the day where it would go. */
  carried?: Carried
  view: ViewParts
  onOpen: () => void
}) {
  const { setNodeRef, isOver } = useDroppable({ id })
  const count = rows.length
  // One more name takes no more room than a line that says so.
  const all = view.props.wait || count <= ROOM + 1
  const visible = compact ? [] : all ? rows : rows.slice(0, ROOM)
  // Without room for its name, what was let go flies to the marks or to the number of the others.
  const hidden = carried && !visible.some(({ key }) => key === carried.row.key)
  const { setNodeRef: setRest } = useDraggable({ id: hidden && carried.rows ? carried.id : `rest ${id}` })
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
        aria-label={`${dayName(id)}, ${entries(count)}`}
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
          dragged={carried?.row.key === row.key ? carried : undefined}
          view={view}
        />
      ))}
      {!compact && count > visible.length && (
        <span ref={setRest} className="view-more">
          {count - visible.length} more
        </span>
      )}
      {compact && count > 0 && (
        <span ref={setRest} className="view-marks">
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
  dragged,
  view,
}: {
  row: ViewRow
  date: string
  movable: boolean
  dragged?: Carried
  view: ViewParts
}) {
  const { setNodeRef, listeners } = useDraggable({
    // A card from the list of a day flies here when that has closed.
    id: dragged?.rows ? dragged.id : row.key,
    data: { row },
    disabled: !movable,
  })
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      className="view-chip"
      data-glide={row.key}
      data-dragging={(dragged && !dragged.rows) || undefined}
      data-done={row.task?.done || undefined}
      title={rowName(row).slice(1, -1)}
      onClick={opensNote(row, view.props)}
    >
      <ChipText row={row} date={date} view={view} />
    </div>
  )
}

function ChipText({ row, date, view }: { row: ViewRow; date: string; view: ViewParts }) {
  const time = timeIn(row.data.get(date)!)
  return (
    <>
      {time && date !== 'edited' && <time>{time}</time>}
      <CardTitle row={row} {...view} />
    </>
  )
}

/** The notes of one day, with a way to change the date, and to add one. */
function DayList({
  rows,
  view,
  canMove,
  add,
  where,
}: {
  rows: ViewRow[]
  view: ViewParts
  canMove: (row: ViewRow) => boolean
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
  view,
  onEdit,
}: {
  row: ViewRow
  movable: boolean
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
