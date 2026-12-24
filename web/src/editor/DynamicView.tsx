import type { KeyboardEvent } from 'react'
import type { ViewActions, ViewProps } from './viewActions'
import type { Group, Summaries, ViewRow } from './views'
import { groupRows } from './views'
import type { ViewSettings } from './viewSettings'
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

/** A dynamic view with its rows, in any layout. */
export function DynamicView({ missing, ...view }: ViewParts & { missing: number }) {
  const { settings, rows, actions } = view
  const { limit, group, tasks } = settings
  const all = group ? groupRows(rows, settings) : [{ value: '', rows }]
  const total = group ? new Set(all.flatMap((one) => one.rows)).size : rows.length
  const groups = limited(all, limit)
  const shown = groups.reduce((sum, one) => sum + one.rows.length, 0)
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
      {settings.layout === 'list' ? (
        <ViewList {...view} groups={groups} />
      ) : (
        <ViewTable {...view} groups={groups} />
      )}
      <small>
        {total
          ? `${cut ? `${shown} of ` : ''}${total} ${noun}${total === 1 ? '' : 's'}`
          : `No matching ${noun}s`}
        {missing > 0 && ` · ${missing} unavailable on this device`}
      </small>
    </div>
  )
}
