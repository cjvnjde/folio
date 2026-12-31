import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { NumberField } from '@base-ui/react/number-field'
import { ArrowDown, ArrowLeft, ArrowUp, ChevronRight, Eye, EyeOff, Folder, Plus, X } from 'lucide-react'
import { forInputMethod } from '../../ui/inputMethod'
import { keyboardClosed } from '../../ui/typing'
import { oneForm } from '../../lib/text'
import { Segments } from '../../ui/Segments'
import { datesOf } from './calendar'
import { moved, OrderedList } from '../parts/OrderedList'
import { Items, keepFocus } from '../parts/ViewMenu'
import {
  columnLabel,
  columnsOf,
  filtersOf,
  groupLabel,
  groupRows,
  selectRows,
  valueLabel,
  valuesOf,
  type Choice,
  type Summaries,
} from './views'
import {
  MOST_COLUMNS,
  MOST_ROWS,
  dateOf,
  groupOf,
  orderOf,
  otherSource,
  type FilterValue,
  type ViewSettings,
} from './viewSettings'

// The menus in the toolbar of a dynamic view.

interface MenuProps {
  settings: ViewSettings
  notes: Summaries
  change: (wanted: Partial<ViewSettings>) => void
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const same = (one: FilterValue | undefined, other: FilterValue) =>
  one !== undefined && String(one) === String(other)

/** What a view lists, and from which folder. */
export function SourceMenu({ settings, change, folders }: MenuProps & { folders: string[] }) {
  const { tasks } = settings
  const alike = folders.filter((path) => oneForm(path) === oneForm(settings.folder))
  const folder = !folders.includes(settings.folder) && alike.length === 1 ? alike[0] : settings.folder
  const all = !folder || folders.includes(folder) ? folders : [folder, ...folders]
  return (
    <>
      <Segments
        label="Show"
        value={tasks ? 'tasks' : 'notes'}
        options={[
          ['notes', 'Notes'],
          ['tasks', 'Tasks'],
        ]}
        onChange={() => change(otherSource(settings))}
      />
      <hr />
      <Items
        label="Folder"
        items={['', ...all].map((path) => ({ value: path, label: path || 'All folders' }))}
        icon={<Folder />}
        chosen={(path) => path === folder}
        onPick={(folder) => change({ folder })}
      />
    </>
  )
}

/** The properties that show, in their order. */
export function ColumnsMenu({ settings, notes, change }: MenuProps) {
  const { columns, tasks } = settings
  const label = (name: string) => capital(columnLabel(name, tasks))
  const more = columnsOf(notes, tasks).filter((name) => !columns.includes(name))
  return (
    <>
      <OrderedList
        label="Columns"
        items={columns.map((name, i) => ({
          // The same column can be there twice.
          key: name + columns.slice(0, i).filter((other) => other === name).length,
          name: label(name),
          button: (
            <button
              type="button"
              className="icon"
              title="Remove"
              aria-label={`Remove ${label(name)}`}
              disabled={columns.length === 1}
              onClick={(event) => {
                keepFocus(event.currentTarget)
                change({ columns: columns.filter((_, j) => j !== i) })
              }}
            >
              <X />
            </button>
          ),
        }))}
        move={(from, to) => change({ columns: moved(columns, from, to) })}
      />
      {columns.length < MOST_COLUMNS && more.length > 0 && (
        <>
          <h3>Add</h3>
          <Items
            label="Add a column"
            items={more.map((name) => ({ value: name, label: label(name) }))}
            mark={<Plus />}
            onPick={(name) => change({ columns: [...columns, name] })}
          />
        </>
      )}
    </>
  )
}

/** What the days of a calendar come from: properties with dates, and the last edit. */
export function DateMenu({ settings, notes, change }: MenuProps) {
  const date = dateOf(settings)
  return (
    <Items
      label="Place by"
      items={[...new Set([...datesOf(notes), date, 'edited'])].map((name) => ({
        value: name,
        label: capital(columnLabel(name, false)),
      }))}
      chosen={(name) => name === date}
      onPick={(name) => change({ date: name })}
    />
  )
}

/** What the rows have in common in a group, and the order of the groups. */
export function GroupMenu({ settings, notes, change }: MenuProps) {
  const { order, hidden, tasks, layout } = settings
  const group = groupOf(settings)
  const board = layout === 'board'
  const groups = useMemo(
    () => (group ? groupRows(selectRows(settings, notes), { ...settings, group }) : []),
    [group, settings, notes],
  )
  const values = groups.map(({ value }) => value)
  // Nobody looks for one task or one path. The note of a task is another matter.
  const names = columnsOf(notes, tasks).filter(
    (name) => !['task', 'path', ...(tasks ? [] : ['note'])].includes(name),
  )
  const label = (value: string) => groupLabel(group, value, tasks)

  function move(from: number, to: number) {
    change({ order: orderOf(moved(values, from, to), to, settings) })
  }
  const eye = (value: string, shows: boolean) => (
    <button
      type="button"
      className="icon"
      title={shows ? 'Hide' : 'Show'}
      aria-label={`${shows ? 'Hide' : 'Show'} ${label(value)}`}
      onClick={(event) => {
        keepFocus(event.currentTarget)
        change({ hidden: shows ? [...hidden, value] : hidden.filter((one) => one !== value) })
      }}
    >
      {shows ? <Eye /> : <EyeOff />}
    </button>
  )
  return (
    <>
      {group && (
        <>
          <OrderedList
            label="Groups"
            items={groups.map(({ value, rows }) => ({
              key: value,
              name: label(value),
              detail: rows.length,
              button: eye(value, true),
            }))}
            move={move}
          />
          {hidden.map((value) => (
            <div key={value} className="view-pair is-hidden">
              <span>{label(value)}</span>
              {eye(value, false)}
            </div>
          ))}
          {board && (
            <input
              className="view-find"
              aria-label="Add a column"
              placeholder="Add a column"
              autoComplete="off"
              onKeyDown={(event) => {
                const { currentTarget: field, key } = event
                const value = field.value.trim()
                if (key !== 'Enter' || forInputMethod(event) || !value) return
                event.preventDefault()
                field.value = ''
                if (values.includes(value)) return
                // A column that is in the order also stays when it is empty.
                const all = [...values.filter(Boolean), value, ...values.filter((one) => !one)]
                const left = hidden.filter((one) => one !== value)
                change({ order: [...all, ...order.filter((one) => left.includes(one))], hidden: left })
              }}
            />
          )}
          <h3>Group by</h3>
        </>
      )}
      <Items
        label="Group by"
        items={[...(board ? [] : ['']), ...new Set([...names, ...(group ? [group] : [])])].map((name) => ({
          value: name,
          label: name ? capital(columnLabel(name, tasks)) : 'None',
        }))}
        chosen={(name) => name === group}
        onPick={(name) => name !== group && change({ group: name, order: [], hidden: [] })}
      />
    </>
  )
}

/** The values that a note must have. A property opens a page with its values. */
export function FilterMenu({ settings, notes, change }: MenuProps) {
  const { filters, tasks } = settings
  // The property whose values show.
  const [page, setPage] = useState<string>()
  const top = useRef<HTMLDivElement>(null)
  const label = (name: string) => capital(columnLabel(name, tasks))

  // The other page starts at its top, with the focus on its first choice.
  const shown = useRef(page)
  useLayoutEffect(() => {
    if (shown.current === page) return
    shown.current = page
    const menu = top.current!.closest<HTMLElement>('.view-menu')!
    menu.scrollTop = 0
    const first = keyboardClosed() ? null : menu.querySelector<HTMLElement>('[data-choice]')
    ;(first ?? menu).focus({ preventScroll: true })
  }, [page])

  if (page !== undefined) {
    const values = valuesOf(notes, page, tasks)
    const now = filters.get(page)
    const only = values.length > 0 && values.every(({ value }) => typeof value === 'boolean')
    return (
      <>
        <div ref={top} className="view-back">
          <button
            type="button"
            className="icon"
            title="Back"
            aria-label="Back"
            onClick={() => setPage(undefined)}
          >
            <ArrowLeft />
          </button>
          {label(page)}
        </div>
        <Items
          key={page}
          label={label(page)}
          items={values.map(({ value, count }) => ({
            value,
            label: valueLabel(page, value, tasks),
            detail: count,
          }))}
          chosen={(value) => same(now, value)}
          typed={only ? undefined : (text) => typedValue(text, values)}
          onPick={(value) => {
            change({ filters: new Map(filters).set(page, value) })
            setPage(undefined)
          }}
        />
      </>
    )
  }
  const more = filtersOf(notes, tasks).filter((name) => !filters.has(name))
  return (
    <>
      <div ref={top}>
        {[...filters].map(([name, value]) => (
          <div key={name} className="view-pair">
            <button type="button" className="view-item" data-choice onClick={() => setPage(name)}>
              <span>{label(name)}</span>
              <small>{valueLabel(name, value, tasks)}</small>
            </button>
            <button
              type="button"
              className="icon"
              title="Remove"
              aria-label={`Remove filter ${label(name)}`}
              onClick={(event) => {
                keepFocus(event.currentTarget)
                change({ filters: new Map([...filters].filter(([other]) => other !== name)) })
              }}
            >
              <X />
            </button>
          </div>
        ))}
      </div>
      {filters.size > 0 && more.length > 0 && <h3>Add a filter</h3>}
      <Items
        label="Add a filter"
        items={more.map((name) => ({ value: name, label: label(name) }))}
        mark={<ChevronRight />}
        onPick={setPage}
      />
    </>
  )
}

// A number stands for itself in a property of numbers, and is text in any other.
function typedValue(text: string, values: Choice[]): FilterValue {
  const numbers = values.some(({ value }) => typeof value === 'number')
  return numbers && Number.isFinite(Number(text)) ? Number(text) : text
}

/** The order of the rows, and how many there can be. */
export function SortMenu({ settings, notes, change }: MenuProps) {
  const { sort, columns, tasks, limit } = settings
  const id = useId()
  const down = sort.startsWith('-')
  const by = down ? sort.slice(1) : sort
  const names = new Set([...columnsOf(notes, tasks), ...columns, by])
  return (
    <>
      <Segments
        label="Order"
        value={down ? 'down' : 'up'}
        options={[
          [
            'up',
            <>
              <ArrowUp /> Ascending
            </>,
          ],
          [
            'down',
            <>
              <ArrowDown /> Descending
            </>,
          ],
        ]}
        onChange={(order) => change({ sort: order === 'down' ? '-' + by : by })}
      />
      <Items
        label="Sort by"
        items={[...names].map((name) => ({ value: name, label: capital(columnLabel(name, tasks)) }))}
        chosen={(name) => name === by}
        onPick={(name) => change({ sort: down ? '-' + name : name })}
      />
      <div className="view-limit">
        <label htmlFor={id}>Show at most</label>
        <NumberField.Root
          key={limit}
          id={id}
          defaultValue={limit}
          min={1}
          max={MOST_ROWS}
          format={{ maximumFractionDigits: 0, useGrouping: false }}
          onValueCommitted={(value) => value && change({ limit: value })}
        >
          <NumberField.Input
            onKeyDown={(event) => {
              if (event.key === 'Enter') keepFocus(event.currentTarget)
            }}
          />
        </NumberField.Root>
      </div>
    </>
  )
}
