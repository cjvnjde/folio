import { useState, type KeyboardEvent, type MouseEvent } from 'react'
import type { ShownGroup, ViewParts } from './DynamicView'
import { hasDate, RowContent, textOf } from './RowParts'
import { ValueEditor } from './ValueEditor'
import { filled, GroupName, useClosed } from './ViewGroups'
import { columnLabel, glideId, isProperty, typeOf, type ViewRow } from './views'

/** The rows with a column for each property, whose values can be changed in place. */
export function ViewTable({ groups, ...view }: ViewParts & { groups: ShownGroup[] }) {
  const { settings, notes, props, actions } = view
  const { columns, tasks, group } = settings
  const { isClosed, toggle } = useClosed(view)
  // The value that is being changed, as it was when that began.
  const [edited, setEdited] = useState<{ row: ViewRow; name: string; cell: HTMLElement }>()
  const canEdit = (name: string, row: ViewRow) => !!props.editNote && isProperty(name, row, tasks)

  function cell(row: ViewRow, name: string, index: number) {
    const text = textOf(row, name, tasks)
    const day = hasDate(row, name) ? 'view-day' : undefined
    const first = !index && !columns.includes('note')
    if (first || !canEdit(name, row))
      return (
        <td key={index} className={day}>
          <RowContent {...view} row={row} name={name} index={index} />
        </td>
      )
    const type = typeOf(notes, name, row)
    const label = `${name}: ${text}`
    if (type === 'Checkbox') {
      const value = row.data.get(name)
      const change = () => void actions.setValue(row, name, { type, value: String(value !== 'true') })
      return (
        <td key={index} className="is-editable" onClick={(event) => (event.stopPropagation(), change())}>
          <input
            type="checkbox"
            className={value ? 'view-check' : 'view-check is-missing'}
            aria-label={label}
            checked={value === 'true'}
            onClick={(event) => event.stopPropagation()}
            onChange={change}
          />
        </td>
      )
    }
    const edit = (cell: HTMLElement) => setEdited({ row, name, cell })
    return (
      <td
        key={index}
        className={day ? 'view-day is-editable' : 'is-editable'}
        data-open={(edited?.row.key === row.key && edited.name === name) || undefined}
        tabIndex={-1}
        aria-label={label}
        aria-haspopup="dialog"
        onClick={(event: MouseEvent<HTMLElement>) => {
          event.stopPropagation()
          // Selecting some of the text is no click.
          if (window.getSelection()?.isCollapsed !== false) edit(event.currentTarget)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== 'F2') return
          event.preventDefault()
          edit(event.currentTarget)
        }}
      >
        {text}
      </td>
    )
  }
  const line = (row: ViewRow, group: string) => (
    <tr key={row.key} data-glide={glideId(row, settings.group, group)}>
      {columns.map((name, index) => cell(row, name, index))}
    </tr>
  )
  return (
    <>
      <table className="view-rows" role={props.editNote && 'grid'} onKeyDown={moveBetweenCells}>
        <thead>
          <tr>
            {columns.map((name, i) => (
              <th key={i} scope="col">
                {columnLabel(name, tasks)}
              </th>
            ))}
          </tr>
        </thead>
        {group ? (
          filled(groups).map((one) => (
            <tbody key={one.value}>
              <tr className="view-group-row" data-glide={`group ${one.value}`}>
                <th colSpan={columns.length} scope="rowgroup">
                  <GroupName
                    group={one}
                    settings={settings}
                    open={!isClosed(one.value)}
                    toggle={() => toggle(one.value)}
                  />
                </th>
              </tr>
              {!isClosed(one.value) && one.rows.map((row) => line(row, one.value))}
            </tbody>
          ))
        ) : (
          <tbody>{groups[0].rows.map((row) => line(row, ''))}</tbody>
        )}
      </table>
      {edited && (
        <ValueEditor
          key={edited.row.key + edited.name}
          {...edited}
          notes={notes}
          tasks={tasks}
          onClose={(value) => {
            setEdited(undefined)
            if (value) void actions.setValue(edited.row, edited.name, value)
          }}
        />
      )}
    </>
  )
}

// The arrow keys go from cell to cell. In a cell with a link or a checkbox, that has the focus.
function moveBetweenCells(event: KeyboardEvent<HTMLTableElement>) {
  const [dx, dy] =
    { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key] ?? []
  const cell = (event.target as Element).closest<HTMLTableCellElement>('td, th')
  if (dx === undefined || !cell || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
  const rows = [...event.currentTarget.rows].slice(1)
  const row = rows[rows.indexOf(cell.parentElement as HTMLTableRowElement) + dy]
  // The name of a group is as wide as the table.
  const next = row?.cells[Math.min(cell.cellIndex + dx, row.cells.length - 1)]
  if (!next) return
  event.preventDefault()
  ;(next.querySelector<HTMLElement>('button, input') ?? next).focus()
}
