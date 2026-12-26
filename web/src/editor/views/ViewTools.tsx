import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { CalendarDays, LayoutGrid, List, SquareKanban, Table2 } from 'lucide-react'
import { datesOf } from './calendar'
import { Kinds, SettingsTools, ToolMenu, type ToolActions } from '../parts/SettingsTools'
import type { EditorProps } from '../types'
import { ColumnsMenu, DateMenu, FilterMenu, GroupMenu, SortMenu, SourceMenu } from './ViewToolMenus'
import { foldersOf, type OtherNotes, type Summaries } from './views'
import { dateOf, openSettings, type ViewSettings } from './viewSettings'

interface Props {
  /** The YAML of the view. */
  source: string
  /** Whether it shows above the view. */
  markdown: boolean
  props: Pick<EditorProps, 'doc' | 'entries' | 'read'>
  others: OtherNotes
  actions: ToolActions<ViewSettings>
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
  const notes = useNotes(last, props, others)
  const { change } = actions
  const all = last && { settings: last, notes, change }
  const used = last?.filters.size
  return (
    <SettingsTools
      label="Dynamic view tools"
      markdown={markdown}
      fixed={!settings}
      message={message}
      actions={actions}
    >
      <Kinds
        options={layouts}
        value={last?.layout}
        onChoose={(layout) =>
          change({ layout, ...(layout === 'calendar' && last && usualDate(last, notes)) })
        }
      />
      <ToolMenu name="Source" label={last?.tasks ? 'Tasks' : 'Notes'}>
        {all && <SourceMenu {...all} folders={foldersOf(props.entries)} />}
      </ToolMenu>
      <ToolMenu name={!last || last.layout === 'table' ? 'Columns' : 'Properties'}>
        {all && <ColumnsMenu {...all} />}
      </ToolMenu>
      <ToolMenu name="Filter" label={<>Filter {!!used && <span className="view-count">{used}</span>}</>}>
        {all && <FilterMenu {...all} />}
      </ToolMenu>
      {last?.layout === 'calendar' ? (
        <ToolMenu name="Date">{all && <DateMenu {...all} />}</ToolMenu>
      ) : (
        <ToolMenu name="Group">{all && <GroupMenu {...all} />}</ToolMenu>
      )}
      <ToolMenu name="Sort">{all && <SortMenu {...all} />}</ToolMenu>
    </SettingsTools>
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
