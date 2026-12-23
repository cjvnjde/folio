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
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  CodeXml,
  Folder,
  GripVertical,
  List,
  Plus,
  Table2,
  X,
} from 'lucide-react'
import { BackCloses } from '../ui/BackCloses'
import { keyboardClosed } from '../ui/typing'
import { pointerDrag } from './pointerDrag'
import type { EditorProps } from './types'
import {
  columnLabel,
  columnsOf,
  foldersOf,
  valueLabel,
  valuesOf,
  type Choice,
  type OtherNotes,
  type Summaries,
} from './views'
import {
  MOST_COLUMNS,
  MOST_ROWS,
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

const layouts = [
  ['table', 'Table', Table2],
  ['list', 'List', List],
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
            onClick={() => change({ layout })}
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
        {open('Columns', (all) => (
          <ColumnsMenu {...all} />
        ))}
        {open(
          'Filter',
          (all) => (
            <FilterMenu {...all} />
          ),
          <>Filter {!!used && <span className="view-count">{used}</span>}</>,
        )}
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
    void read(folder, tasks, controller.signal)
    return () => controller.abort()
  }, [folder, tasks, props.entries])
  return notes
}

interface MenuProps {
  settings: ViewSettings
  notes: Summaries
  change: Change
}

// What is chosen can leave the menu with the button that was pressed.
const keepFocus = (element: Element) =>
  element.closest<HTMLElement>('.view-menu')?.focus({ preventScroll: true })

function Menu({ name, children }: { name: string; children: ReactNode }) {
  const popup = useRef<HTMLDivElement>(null)
  // The arrow keys go from one choice to the next, as in other menus.
  function press(event: KeyboardEvent) {
    const by = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!by || event.defaultPrevented) return
    const all = [...popup.current!.querySelectorAll<HTMLElement>('[data-choice]')]
    const at = all.indexOf(document.activeElement as HTMLElement)
    event.preventDefault()
    all.at(at < 0 && by < 0 ? -1 : (at + by) % all.length)?.focus()
  }
  return (
    <Popover.Popup
      ref={popup}
      className="menu view-menu"
      aria-label={name}
      // The first column would be the one to move.
      initialFocus={name === 'Columns' ? popup : undefined}
      onKeyDown={press}
    >
      {children}
      <BackCloses />
    </Popover.Popup>
  )
}

function Segments<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: readonly (readonly [T, ReactNode])[]
  onChange: (value: T) => void
}) {
  return (
    <ToggleGroup
      className="view-segments"
      aria-label={label}
      value={[value]}
      onValueChange={([next]) => next && onChange(next)}
    >
      {options.map(([one, name]) => (
        <Toggle key={one} value={one}>
          {name}
        </Toggle>
      ))}
    </ToggleGroup>
  )
}

interface Item<T> {
  value: T
  label: string
  detail?: ReactNode
}

interface ItemsProps<T> {
  label: string
  items: Item<T>[]
  onPick: (value: T) => void
  /** The current choice. Without it, each item is something to do. */
  chosen?: (value: T) => boolean
  icon?: ReactNode
  /** Shown at the end of an item that is something to do. */
  mark?: ReactNode
  /** Makes a value of any text, for a list that doesn't have all of them. */
  typed?: (text: string) => T
}

/** A list to choose from. A long one has a box to find something in it. */
function Items<T extends FilterValue>({ label, items, onPick, chosen, icon, mark, typed }: ItemsProps<T>) {
  const [text, setText] = useState('')
  const query = text.trim()
  const found = items.filter((item) => item.label.toLowerCase().includes(query.toLowerCase()))
  const exact = found.find((item) => item.label.toLowerCase() === query.toLowerCase())
  const other = typed && query && !exact ? { value: typed(query), label: `“${query}”` } : undefined
  const shown: Item<T>[] = other ? [...found, other] : found
  const first = exact ?? other ?? found[0]
  return (
    <>
      {(typed || items.length > 10) && (
        <input
          className="view-find"
          data-choice
          aria-label={label}
          placeholder={typed ? 'Find or type a value' : 'Find'}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || !query || !first) return
            // The next page would get the key as well.
            event.preventDefault()
            onPick(first.value)
          }}
        />
      )}
      <div role={chosen ? 'listbox' : 'group'} aria-label={label}>
        {shown.map(({ value, label, detail }) => {
          const selected = chosen?.(value)
          return (
            <button
              key={typeof value + String(value)}
              type="button"
              className="view-item"
              data-choice
              role={chosen && 'option'}
              aria-selected={selected}
              onClick={(event) => {
                onPick(value)
                if (!chosen) keepFocus(event.currentTarget)
              }}
            >
              {icon}
              <span>{label}</span>
              {detail !== undefined && <small>{detail}</small>}
              {selected ? <Check className="is-chosen" /> : mark}
            </button>
          )
        })}
      </div>
    </>
  )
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

function ColumnsMenu({ settings, notes, change }: MenuProps) {
  const { columns, tasks } = settings
  const list = useRef<HTMLDivElement>(null)
  // Where the column that is being dragged comes from, and where it would go.
  const [drag, setDrag] = useState<{ from: number; to: number }>()
  const dropped = useRef<number>(undefined)
  const label = (name: string) => capital(columnLabel(name, tasks))
  const order = drag ? moved([...columns.keys()], drag.from, drag.to) : [...columns.keys()]

  function move(from: number, to: number) {
    if (from === to || to < 0 || to >= columns.length) return
    dropped.current = to
    change({ columns: moved(columns, from, to) })
  }
  // The column that was moved keeps the focus.
  useLayoutEffect(() => {
    if (dropped.current === undefined) return
    list.current!.querySelectorAll<HTMLElement>('.view-grip')[dropped.current]?.focus()
    dropped.current = undefined
  }, [columns])

  function grab(event: PointerEvent<HTMLElement>, from: number) {
    if (event.button) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    let to = from
    pointerDrag(event.currentTarget, event.nativeEvent, {
      move(_dx, _dy, { clientY }) {
        const { top, height } = list.current!.getBoundingClientRect()
        const place = Math.floor(((clientY - top) / height) * columns.length)
        const next = Math.max(0, Math.min(place, columns.length - 1))
        if (next === to) return
        to = next
        setDrag({ from, to })
      },
      end(complete) {
        setDrag(undefined)
        if (complete) move(from, to)
      },
    })
  }
  const more = columnsOf(notes, tasks).filter((name) => !columns.includes(name))
  return (
    <>
      <div ref={list} role="group" aria-label="Columns" className="view-columns">
        {columns.map((name, i) => (
          <div
            // The same column can be there twice.
            key={name + columns.slice(0, i).filter((other) => other === name).length}
            className={drag?.from === i ? 'view-pair is-dragged' : 'view-pair'}
            style={{ order: order.indexOf(i) }}
          >
            <button
              type="button"
              className="view-grip"
              title="Drag, or use the arrow keys"
              aria-label={`Move ${label(name)}`}
              onPointerDown={(event) => grab(event, i)}
              onKeyDown={(event) => {
                const by = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
                if (!by) return
                event.preventDefault()
                move(i, i + by)
              }}
            >
              <GripVertical />
            </button>
            <span>{label(name)}</span>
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
          </div>
        ))}
      </div>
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
  // A folder is chosen with the notes, and nobody looks for one task or one path.
  const more = columnsOf(notes, tasks).filter(
    (name) => !filters.has(name) && !['task', 'path', 'folder'].includes(name),
  )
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
