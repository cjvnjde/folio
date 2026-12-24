import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { NumberField } from '@base-ui/react/number-field'
import { Popover } from '@base-ui/react/popover'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CalendarDays,
  ChevronDown,
  CodeXml,
  Eye,
  EyeOff,
  Folder,
  GripVertical,
  LayoutGrid,
  List,
  Plus,
  SquareKanban,
  Table2,
  X,
} from 'lucide-react'
import { keyboardClosed } from '../ui/typing'
import { datesOf } from './calendar'
import { pointerDrag } from './pointerDrag'
import type { EditorProps } from './types'
import { Items, keepFocus, Menu, Segments } from './ViewMenu'
import {
  columnLabel,
  columnsOf,
  filtersOf,
  foldersOf,
  groupLabel,
  groupRows,
  selectRows,
  valueLabel,
  valuesOf,
  type Choice,
  type OtherNotes,
  type Summaries,
} from './views'
import {
  MOST_COLUMNS,
  MOST_ROWS,
  dateOf,
  groupOf,
  openSettings,
  otherSource,
  type FilterValue,
  type ViewSettings,
} from './viewSettings'

type Change = (wanted: Partial<ViewSettings>) => void

interface Props {
  /** The YAML of the view. */
  source: string
  /** Whether it shows above the view. */
  markdown: boolean
  props: Pick<EditorProps, 'doc' | 'entries' | 'read'>
  others: OtherNotes
  actions: {
    change: Change
    toggleMarkdown: () => void
    leave: () => void
    revert: (forward: boolean) => void
  }
}

// Only these layouts have columns to read down. The others show the properties on cards.
const inColumns = ({ layout }: ViewSettings) => layout === 'table' || layout === 'list'

const layouts = [
  ['table', 'Table', Table2],
  ['list', 'List', List],
  ['board', 'Board', SquareKanban],
  ['cards', 'Cards', LayoutGrid],
  ['calendar', 'Calendar', CalendarDays],
] as const

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const same = (one: FilterValue | undefined, other: FilterValue) =>
  one !== undefined && String(one) === String(other)

/** The toolbar of the open dynamic view. */
export function ViewTools({ source, markdown, props, others, actions }: Props) {
  const { settings, message } = useMemo(() => openSettings(source), [source])
  // The buttons stay as they were while there is a mistake in the Markdown.
  const [last, setLast] = useState(settings)
  if (settings && settings !== last) setLast(settings)
  const [menu, setMenu] = useState<string>()
  const group = useRef<HTMLDivElement>(null)
  const notes = useNotes(last, props, others)
  // The Markdown has the focus when there is nothing to change here.
  const start = useEffectEvent(() => settings && group.current!.focus({ preventScroll: true }))
  useEffect(() => void start(), [])

  function press(event: KeyboardEvent) {
    const { key, target } = event
    if (key === 'Escape' && !menu) actions.leave()
    else if (
      (event.metaKey || event.ctrlKey) &&
      /^[zy]$/i.test(key) &&
      !(target instanceof HTMLInputElement && target.value)
    )
      actions.revert(event.shiftKey || key.toLowerCase() === 'y')
    else return
    event.preventDefault()
    event.stopPropagation()
  }
  const used = last?.filters.size
  const { change } = actions
  const open = (name: string, content: (all: MenuProps) => ReactNode, label: ReactNode = name) => (
    <Popover.Root
      key={name}
      open={menu === name && !!settings}
      onOpenChange={(shown) => setMenu(shown ? name : undefined)}
    >
      <Popover.Trigger className="edit-menu has-name" disabled={!settings}>
        {label}
        <ChevronDown />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="folio-view-layer" align="start" sideOffset={9} collisionPadding={8}>
          {settings && <Menu name={name}>{content({ settings, notes, change })}</Menu>}
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
  return (
    <div
      ref={group}
      role="group"
      aria-label="Dynamic view tools"
      className="edit-tools view-tools"
      tabIndex={-1}
      onKeyDown={press}
    >
      <div className="edit-row">
        {layouts.map(([layout, name, Icon]) => (
          <button
            key={layout}
            type="button"
            title={name}
            aria-label={name}
            aria-pressed={last?.layout === layout}
            disabled={!settings}
            onClick={() => change({ layout, ...(layout === 'calendar' && usualDate(settings!, notes)) })}
          >
            <Icon />
          </button>
        ))}
        <hr />
        {open(
          'Source',
          (all) => (
            <SourceMenu {...all} folders={foldersOf(props.entries)} />
          ),
          last?.tasks ? 'Tasks' : 'Notes',
        )}
        {open(!last || inColumns(last) ? 'Columns' : 'Properties', (all) => (
          <ColumnsMenu {...all} />
        ))}
        {open(
          'Filter',
          (all) => (
            <FilterMenu {...all} />
          ),
          <>Filter {!!used && <span className="view-count">{used}</span>}</>,
        )}
        {last?.layout === 'calendar'
          ? open('Date', (all) => <DateMenu {...all} />)
          : open('Group', (all) => <GroupMenu {...all} />)}
        {open('Sort', (all) => (
          <SortMenu {...all} />
        ))}
        <hr />
        <button
          type="button"
          title={markdown ? 'Hide source' : 'Show source'}
          aria-label={markdown ? 'Hide source' : 'Show source'}
          aria-pressed={markdown}
          onClick={actions.toggleMarkdown}
        >
          <CodeXml />
        </button>
      </div>
      {message && <p role="status">{message}</p>}
    </div>
  )
}

// The other notes in the folder of the view, for what they have to choose from. The
// last ones stay until those of another folder are there.
function useNotes(settings: ViewSettings | null, props: Props['props'], others: OtherNotes) {
  const [notes, setNotes] = useState<Summaries>(() => new Map())
  const read = useEffectEvent(async (folder: string, tasks: boolean, signal: AbortSignal) => {
    try {
      setNotes((await others.read(props, { folder, tasks }, signal)).notes)
    } catch {
      // It is closed, or already reads another folder.
    }
  })
  const { folder, tasks } = settings ?? {}
  useEffect(() => {
    if (folder === undefined || tasks === undefined) return
    const controller = new AbortController()
    const { signal } = controller
    void read(folder, tasks, signal)
    others.watch(() => void read(folder, tasks, signal), signal)
    return () => controller.abort()
  }, [folder, tasks, props.entries, others])
  return notes
}

interface MenuProps {
  settings: ViewSettings
  notes: Summaries
  change: Change
}

function SourceMenu({ settings, change, folders }: MenuProps & { folders: string[] }) {
  const { tasks, folder } = settings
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

function moved<T>(items: T[], from: number, to: number) {
  const result = [...items]
  result.splice(to, 0, ...result.splice(from, 1))
  return result
}

interface Ordered {
  key: string
  name: string
  /** Shown behind the name. */
  detail?: ReactNode
  button: ReactNode
}

/** Names in an order that the pointer and the arrow keys change. */
function OrderedList({
  label,
  items,
  move,
}: {
  label: string
  items: Ordered[]
  move: (from: number, to: number) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  // Where the item that is being dragged comes from, and where it would go.
  const [drag, setDrag] = useState<{ from: number; to: number }>()
  const dropped = useRef<{ key: string; to: number }>(undefined)
  const order = drag ? moved([...items.keys()], drag.from, drag.to) : [...items.keys()]

  function drop(from: number, to: number) {
    if (from === to || to < 0 || to >= items.length) return
    dropped.current = { key: items[from].key, to }
    move(from, to)
  }
  // The item that was moved keeps the focus.
  useLayoutEffect(() => {
    const { key, to } = dropped.current ?? {}
    if (to === undefined || items[to]?.key !== key) return
    dropped.current = undefined
    list.current!.querySelectorAll<HTMLElement>('.view-grip')[to]?.focus()
  }, [items])

  function grab(event: PointerEvent<HTMLElement>, from: number) {
    if (event.button) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    let to = from
    pointerDrag(event.currentTarget, event.nativeEvent, {
      move(_dx, _dy, { clientY }) {
        const { top, height } = list.current!.getBoundingClientRect()
        const place = Math.floor(((clientY - top) / height) * items.length)
        const next = Math.max(0, Math.min(place, items.length - 1))
        if (next === to) return
        to = next
        setDrag({ from, to })
      },
      end(complete) {
        setDrag(undefined)
        if (complete) drop(from, to)
      },
    })
  }
  return (
    <div ref={list} role="group" aria-label={label} className="view-columns">
      {items.map(({ key, name, detail, button }, i) => (
        <div
          key={key}
          className={drag?.from === i ? 'view-pair is-dragged' : 'view-pair'}
          style={{ order: order.indexOf(i) }}
        >
          <button
            type="button"
            className="view-grip"
            title="Drag, or use the arrow keys"
            aria-label={`Move ${name}`}
            onPointerDown={(event) => grab(event, i)}
            onKeyDown={(event) => {
              const by = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
              if (!by) return
              event.preventDefault()
              drop(i, i + by)
            }}
          >
            <GripVertical />
          </button>
          <span>{name}</span>
          {detail !== undefined && <small>{detail}</small>}
          {button}
        </div>
      ))}
    </div>
  )
}

function ColumnsMenu({ settings, notes, change }: MenuProps) {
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

// A calendar needs dates. If no note has the property that it uses, another one is better.
function usualDate(settings: ViewSettings, notes: Summaries) {
  const dates = datesOf(notes)
  return dates.length && !dates.includes(dateOf(settings)) ? { date: dates[0] } : undefined
}

/** What the days of a calendar come from: properties with dates, and the last edit. */
function DateMenu({ settings, notes, change }: MenuProps) {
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

function GroupMenu({ settings, notes, change }: MenuProps) {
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

  // A column of a board that is in the order also stays when it is empty.
  const arrange = (values: string[]) =>
    change({ order: [...values, ...order.filter((value) => hidden.includes(value))] })
  function move(from: number, to: number) {
    const all = moved(values, from, to)
    // Those behind the last one that was moved follow by name, unless all of them are few.
    arrange(all.length <= 20 ? all : all.slice(0, Math.max(to + 1, order.length)))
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
                if (key !== 'Enter' || event.nativeEvent.isComposing || !value) return
                event.preventDefault()
                field.value = ''
                if (!values.includes(value))
                  arrange([...values.filter(Boolean), value, ...values.filter((one) => !one)])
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

function FilterMenu({ settings, notes, change }: MenuProps) {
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
        mark={<ArrowRight />}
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

function SortMenu({ settings, notes, change }: MenuProps) {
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
