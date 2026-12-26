import type { ReactNode } from 'react'
import { isDate } from '../../vault/dates'
import { relative } from '../../vault/paths'
import type { ViewParts } from './DynamicView'
import { columnLabel, plainValue, valueLabel, type ViewRow } from './views'
import type { ViewSettings } from './viewSettings'

// What the layouts of a dynamic view show of a row.

/** The value of a column in a row, or a dash where there is none. */
export function textOf({ data }: ViewRow, name: string, tasks: boolean) {
  const value = data.get(name)
  return value ? valueLabel(name, value, tasks) : '—'
}

/** Whether a column has a date in this row, which should stay on one line. */
export const hasDate = ({ data }: ViewRow, name: string) => isDate(plainValue(name, data.get(name) ?? ''))

/** Whether a column has the link to the note, and whether it has the checkbox of the task. */
export function rolesOf(name: string, index: number, { columns, tasks }: ViewSettings) {
  const isTask = tasks && name === 'task'
  return {
    linked: isTask || name === 'note' || name === 'path' || (!index && !columns.includes('note')),
    // The checkbox is beside the task, or beside its state if only that is shown.
    ticks: isTask || (tasks && name === 'done' && !columns.includes('task')),
  }
}

type Props = { row: ViewRow } & Pick<ViewParts, 'settings' | 'props' | 'actions'>

/** A column of a row, with the link and the checkbox that belong there. */
export function RowContent({
  row,
  name,
  index,
  settings,
  props,
  actions,
}: Props & { name: string; index: number }) {
  const text = textOf(row, name, settings.tasks)
  const { linked, ticks } = rolesOf(name, index, settings)
  const content = linked ? (
    <NoteLink row={row} props={props}>
      {text}
    </NoteLink>
  ) : (
    text
  )
  if (!ticks) return content
  return (
    <span className="view-task">
      <TaskBox row={row} props={props} actions={actions} /> <span>{content}</span>
    </span>
  )
}

/** A value away from the heading of its column, or nothing if it says nothing there. */
export function namedValue(row: ViewRow, name: string, tasks: boolean): ReactNode {
  const { data, summary } = row
  const value = data.get(name)
  if (!value) return null
  const type = summary.fields.get(name) === value ? summary.types.get(name) : undefined
  // A number or a tick says nothing without its name.
  const label = <span className="view-value-name">{columnLabel(name, tasks)}</span>
  if (type === 'Checkbox') return value === 'true' ? label : null
  const text = textOf(row, name, tasks)
  return type === 'Number' ? (
    <>
      {label} {text}
    </>
  ) : (
    text
  )
}

/** Opens the note of a row. */
function NoteLink({ row, props, children }: { children: ReactNode } & Pick<Props, 'row' | 'props'>) {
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
function TaskBox({ row, props, actions }: Omit<Props, 'settings'>) {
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
