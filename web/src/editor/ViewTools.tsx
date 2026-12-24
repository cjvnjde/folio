import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { Popover } from '@base-ui/react/popover'
import { CalendarDays, ChevronDown, CodeXml, LayoutGrid, List, SquareKanban, Table2 } from 'lucide-react'
import { leaveText } from '../ui/takeFocus'
import { datesOf } from './calendar'
import type { EditorProps } from './types'
import { Menu } from './ViewMenu'
import {
  ColumnsMenu,
  DateMenu,
  FilterMenu,
  GroupMenu,
  SortMenu,
  SourceMenu,
  type MenuProps,
} from './ViewToolMenus'
import { foldersOf, type OtherNotes, type Summaries } from './views'
import { dateOf, openSettings, type ViewSettings } from './viewSettings'

interface Props {
  /** The YAML of the view. */
  source: string
  /** Whether it shows above the view. */
  markdown: boolean
  props: Pick<EditorProps, 'doc' | 'entries' | 'read'>
  others: OtherNotes
  actions: {
    change: MenuProps['change']
    toggleMarkdown: () => void
    leave: () => void
    revert: (forward: boolean) => void
  }
}

const layouts = [
  ['table', 'Table', Table2],
  ['list', 'List', List],
  ['board', 'Board', SquareKanban],
  ['cards', 'Cards', LayoutGrid],
  ['calendar', 'Calendar', CalendarDays],
] as const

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
  const start = useEffectEvent(() => settings && leaveText(group.current))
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
        {open(!last || last.layout === 'table' ? 'Columns' : 'Properties', (all) => (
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

// A calendar needs dates. If no note has the property that it uses, another one is better.
function usualDate(settings: ViewSettings, notes: Summaries) {
  const dates = datesOf(notes)
  return dates.length && !dates.includes(dateOf(settings)) ? { date: dates[0] } : undefined
}
