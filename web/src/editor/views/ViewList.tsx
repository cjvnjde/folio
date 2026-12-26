import type { ShownGroup, ViewParts } from './DynamicView'
import { hasDate, namedValue, rolesOf, RowContent } from './RowParts'
import { Sections } from './ViewGroups'
import { columnLabel, glideId, type ViewRow } from './views'

/** The rows with one line each, without what is empty or shows in another way. */
export function ViewList({ groups, ...view }: ViewParts & { groups: ShownGroup[] }) {
  const { settings } = view
  const { columns, tasks, group } = settings

  function part(row: ViewRow, name: string, index: number) {
    const { linked, ticks } = rolesOf(name, index, settings)
    if (linked || ticks)
      return (
        <span key={index}>
          <RowContent {...view} row={row} name={name} index={index} />
        </span>
      )
    // The heading of its group says it already, or the checkbox of the task.
    if (name === group || (tasks && name === 'done')) return null
    const value = namedValue(row, name, tasks)
    return (
      value && (
        <span
          key={index}
          className={hasDate(row, name) ? 'view-day' : undefined}
          title={columnLabel(name, tasks)}
        >
          {value}
        </span>
      )
    )
  }
  return (
    <Sections groups={groups} view={view}>
      {({ rows, value }) => (
        <ul className="view-rows">
          {rows.map((row) => (
            <li key={row.key} data-glide={glideId(row, group, value)}>
              {columns.map((name, index) => part(row, name, index))}
            </li>
          ))}
        </ul>
      )}
    </Sections>
  )
}
