import type { KeyboardEvent, ReactNode } from 'react'
import type { ViewActions, ViewProps } from './viewActions'
import type { Group, Summaries, ViewRow } from './views'
import { groupRows } from './views'
import { dateOf, groupOf, type KeepSettings, type ViewSettings } from './viewSettings'
import { ViewBoard } from './ViewBoard'
import { ViewCalendar } from './ViewCalendar'
import { ViewCards } from './ViewCards'
import { ViewList, ViewTable } from './ViewTable'

export interface ViewParts {
  settings: ViewSettings
  /** All notes that it can show, for the values that they have. */
  notes: Summaries
  /** The rows that match its filters, in their order. */
  rows: ViewRow[]
  props: ViewProps
  actions: ViewActions
  /** Missing where the note with the view can't be changed, such as in an old version. */
  keep?: KeepSettings
  /** The element around the view. */
  box: HTMLElement
  /** Lets an item come from this place when the view is drawn the next time. */
  slideFrom: (id: string, rect?: DOMRect) => void
}

/** Some of the rows of a group, as many as there is room for. */
export interface ShownGroup extends Group {
  count: number
}

// One group follows the other, so the first ones get the room. The columns of a board are
// side by side: they share it, and small ones leave some to the others.
function limited(groups: Group[], limit: number, share: boolean): ShownGroup[] {
  let left = limit
  const sizes = new Map<Group, number>()
  const turns = share ? groups.toSorted((a, b) => a.rows.length - b.rows.length) : groups
  turns.forEach((group, i) => {
    const room = share ? Math.ceil(left / (turns.length - i)) : left
    const size = Math.min(group.rows.length, room)
    sizes.set(group, size)
    left -= size
  })
  return groups.map((group) => {
    const { value, rows } = group
    return { value, rows: rows.slice(0, sizes.get(group)), count: rows.length }
  })
}

const layouts = { table: ViewTable, list: ViewList, board: ViewBoard, cards: ViewCards }

/** The rows in groups, for every layout but the calendar. */
function Grouped({ children, ...view }: ViewParts & { children: (summary: string) => ReactNode }) {
  const { settings, rows } = view
  const { limit, group, tasks, layout } = settings
  const Layout = layouts[layout as keyof typeof layouts]
  const all = group ? groupRows(rows, settings) : [{ value: '', rows }]
  const total = group ? new Set(all.flatMap((one) => one.rows)).size : rows.length
  const groups = limited(all, limit, layout === 'board')
  const shown = new Set(groups.flatMap((one) => one.rows)).size
  const cut = groups.some((one) => one.rows.length < one.count)
  const noun = tasks ? 'task' : 'note'
  return (
    <>
      <Layout {...view} groups={groups} />
      {children(
        total
          ? `${cut ? `${shown} of ` : ''}${total} ${noun}${total === 1 ? '' : 's'}`
          : `No matching ${noun}s`,
      )}
    </>
  )
}

/** A dynamic view with its rows, in any layout. */
export function DynamicView({ missing, ...parts }: ViewParts & { missing: number }) {
  const { settings, actions } = parts
  const view = { ...parts, settings: { ...settings, group: groupOf(settings), date: dateOf(settings) } }
  const Content = settings.layout === 'calendar' ? ViewCalendar : Grouped

  function press(event: KeyboardEvent) {
    const { key, target } = event
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || key.toLowerCase() !== 'z') return
    if (target instanceof HTMLInputElement && target.type !== 'checkbox') return
    if (!actions.undo()) return
    event.preventDefault()
    event.stopPropagation()
  }
  return (
    <div className="view-box" onKeyDown={press}>
      <Content {...view}>
        {(summary) => (
          <small>
            {summary}
            {missing > 0 && ` · ${missing} unavailable on this device`}
          </small>
        )}
      </Content>
    </div>
  )
}
