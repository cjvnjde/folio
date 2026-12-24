import { useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { readStoredJSON, store } from '../lib/storage'
import { relative } from '../vault/paths'
import type { ShownGroup, ViewParts } from './DynamicView'
import { glide } from './glide'
import { ValueEditor } from './ValueEditor'
import { flushSync } from 'react-dom'
import { columnLabel, glideId, groupLabel, isProperty, typeOf, valueLabel, type ViewRow } from './views'

type Props = ViewParts & { groups: ShownGroup[] }

const plainDate = /^\d{4}-\d\d-\d\d$/

/** How a row shows the value of a column. */
export function textOf({ data }: ViewRow, name: string, tasks: boolean) {
  const value = data.get(name)
  return value ? valueLabel(name, value, tasks) : '—'
}

/** Opens the note of a row. */
export function NoteLink({
  row,
  props,
  children,
}: { row: ViewRow; children: ReactNode } & Pick<ViewParts, 'props'>) {
  const { path } = props.doc
  const target = relative(path, row.entry.path)
  return (
    <button
      type="button"
      className="fr-link"
      data-note-target={target}
      onClick={() => props.onLink(target, false, path)}
    >
      {children}
    </button>
  )
}

/** The checkbox of a task. */
export function TaskBox({ row, props, actions }: { row: ViewRow } & Pick<ViewParts, 'props' | 'actions'>) {
  const { label, done } = row.task!
  return (
    <input
      type="checkbox"
      className="view-check"
      aria-label={label || 'Task'}
      checked={done}
      disabled={!props.editNote}
      onClick={(event) => event.stopPropagation()}
      onChange={() => void actions.tick(row, !done)}
    />
  )
}

// What a cell shows if nobody edits it here.
function Content({ row, name, index, ...view }: Props & { row: ViewRow; name: string; index: number }) {
  const { columns, tasks } = view.settings
  const text = textOf(row, name, tasks)
  const isTask = tasks && name === 'task'
  const link =
    name === 'note' || isTask || name === 'path' || (!index && !columns.includes('note')) ? (
      <NoteLink row={row} props={view.props}>
        {text}
      </NoteLink>
    ) : (
      text
    )
  // The checkbox is beside the task, or beside its state if only that is shown.
  if (!isTask && !(tasks && name === 'done' && !columns.includes('task'))) return link
  return (
    <span className="view-task">
      <TaskBox row={row} {...view} /> <span>{link}</span>
    </span>
  )
}

// Which groups are closed is a matter of this device, as it is for headings.
function useClosed({ props, settings, box }: ViewParts) {
  const key = `folio.view-groups.${props.doc.id}`
  const read = () => {
    const stored = readStoredJSON(key)
    return new Set(Array.isArray(stored) ? stored.map(String) : [])
  }
  const [closed, setClosed] = useState(read)
  const idOf = (value: string) => `${settings.group}: ${value}`
  return {
    isClosed: (value: string) => closed.has(idOf(value)),
    toggle: (value: string) => {
      const next = read()
      if (!next.delete(idOf(value))) next.add(idOf(value))
      store(key, next.size ? JSON.stringify([...next]) : null)
      glide(box, () => flushSync(() => setClosed(next)))
    },
  }
}

/** The name of a group, which opens and closes it. */
function GroupName({
  group,
  open,
  toggle,
  settings,
}: { group: ShownGroup; open: boolean; toggle: () => void } & Pick<ViewParts, 'settings'>) {
  const { value, rows, count } = group
  return (
    <button type="button" className="view-group" aria-expanded={open} onClick={toggle}>
      <ChevronRight />
      <span>{groupLabel(settings.group, value, settings.tasks)}</span>
      <span className="view-group-count">{rows.length < count ? `${rows.length} of ${count}` : count}</span>
    </button>
  )
}

/** The groups that have something to show. Without groups, all rows are in one. */
const filled = (groups: ShownGroup[]) => groups.filter(({ count }) => count)

export function ViewTable({ groups, ...view }: Props) {
  const { settings, notes, props, actions } = view
  const { columns, tasks, group } = settings
  const { isClosed, toggle } = useClosed(view)
  // The value that is being changed, as it was when that began.
  const [edited, setEdited] = useState<{ row: ViewRow; name: string; cell: HTMLElement }>()
  const canEdit = (name: string, row: ViewRow) => !!props.editNote && isProperty(name, row, tasks)

  function cell(row: ViewRow, name: string, index: number) {
    const text = textOf(row, name, tasks)
    const day = plainDate.test(text) ? 'view-day' : undefined
    const first = !index && !columns.includes('note')
    if (first || !canEdit(name, row))
      return (
        <td key={index} className={day}>
          <Content {...view} groups={groups} row={row} name={name} index={index} />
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

export function ViewList({ groups, ...view }: Props) {
  const { settings } = view
  const { isClosed, toggle } = useClosed(view)
  const list = ({ rows, value }: ShownGroup) => (
    <ul className="view-rows">
      {rows.map((row) => (
        <li key={row.key} data-glide={glideId(row, settings.group, value)}>
          {settings.columns.map((name, i) => (
            <span
              key={i}
              className={plainDate.test(textOf(row, name, settings.tasks)) ? 'view-day' : undefined}
            >
              <Content {...view} groups={groups} row={row} name={name} index={i} />
            </span>
          ))}
        </li>
      ))}
    </ul>
  )
  if (!settings.group) return list(groups[0])
  return filled(groups).map((group) => (
    <section key={group.value}>
      <h3 className="view-group-row" data-glide={`group ${group.value}`}>
        <GroupName
          group={group}
          settings={settings}
          open={!isClosed(group.value)}
          toggle={() => toggle(group.value)}
        />
      </h3>
      {!isClosed(group.value) && list(group)}
    </section>
  ))
}
