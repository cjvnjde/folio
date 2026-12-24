import type { KeyboardEvent } from 'react'
import type { ViewActions, ViewProps } from './viewActions'
import type { Group, Summaries, ViewRow } from './views'
import { groupRows } from './views'
import { groupOf, type ViewSettings } from './viewSettings'
import { ViewBoard } from './ViewBoard'
import { ViewList, ViewTable } from './ViewTable'

export interface ViewParts {
  settings: ViewSettings
  /** All notes that it can show, for the values that they have. */
  notes: Summaries
  /** The rows that match its filters, in their order. */
  rows: ViewRow[]
  props: ViewProps
  actions: ViewActions
  /** The element around the view. */
  box: HTMLElement
  /** Lets an item come from this place when the view is drawn the next time. */
  slideFrom: (id: string, rect?: DOMRect) => void
}

/** Some of the rows of a group, as many as there is room for. */
export interface ShownGroup extends Group {
  count: number
}

// The first groups are the ones that matter most, so they get the room.
function limited(groups: Group[], limit: number): ShownGroup[] {
  let left = limit
  return groups.map(({ value, rows }) => {
    const shown = rows.slice(0, left)
    left -= shown.length
    return { value, rows: shown, count: rows.length }
  })
}

const layouts = { table: ViewTable, list: ViewList, board: ViewBoard }

/** A dynamic view with its rows, in any layout. */
export function DynamicView({ missing, ...parts }: ViewParts & { missing: number }) {
  const settings = { ...parts.settings, group: groupOf(parts.settings) }
  const view = { ...parts, settings }
  const { rows, actions } = view
  const { limit, group, tasks, layout } = settings
  const Layout = layouts[layout]
  const all = group ? groupRows(rows, settings) : [{ value: '', rows }]
  const total = group ? new Set(all.flatMap((one) => one.rows)).size : rows.length
  const groups = limited(all, limit)
  const shown = new Set(groups.flatMap((one) => one.rows)).size
  const cut = groups.some((one) => one.rows.length < one.count)
  const noun = tasks ? 'task' : 'note'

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
      <Layout {...view} groups={groups} />
      <small>
        {total
          ? `${cut ? `${shown} of ` : ''}${total} ${noun}${total === 1 ? '' : 's'}`
          : `No matching ${noun}s`}
        {missing > 0 && ` · ${missing} unavailable on this device`}
      </small>
    </div>
  )
}
