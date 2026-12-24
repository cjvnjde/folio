import type { MouseEvent, ReactNode, SyntheticEvent } from 'react'
import { relative } from '../vault/paths'
import type { ViewParts } from './DynamicView'
import { NoteLink, TaskBox, textOf } from './ViewTable'
import { columnLabel, type ViewRow } from './views'

type Props = { row: ViewRow } & Pick<ViewParts, 'settings' | 'props' | 'actions'>

/** The title of a card: the name of the note, or a task with its checkbox. */
export function CardTitle({ row, settings, ...view }: Props) {
  const link = (
    <NoteLink row={row} props={view.props}>
      {textOf(row, settings.tasks ? 'task' : 'note', settings.tasks)}
    </NoteLink>
  )
  if (!settings.tasks) return link
  return (
    <span className="view-task">
      <TaskBox row={row} {...view} /> <span>{link}</span>
    </span>
  )
}

// A number or a tick says nothing without its name.
function described({ data, summary }: ViewRow, name: string, text: string): ReactNode {
  const type = summary.fields.get(name) === data.get(name) ? summary.types.get(name) : undefined
  const label = <span className="view-card-name">{columnLabel(name, false)}</span>
  if (type === 'Checkbox') return data.get(name) === 'true' && label
  return type === 'Number' ? (
    <>
      {label} {text}
    </>
  ) : (
    text
  )
}

/** The chosen columns on a card, without those that are empty or that it shows in another way. */
export function CardValues({ row, settings, seen }: Props & { seen: string[] }) {
  const { columns, tasks } = settings
  const hidden = [...seen, ...(tasks ? ['task', 'done'] : ['note'])]
  const values = [...new Set(columns)]
    .filter((name) => !hidden.includes(name) && row.data.get(name))
    .map((name) => [name, described(row, name, textOf(row, name, tasks))] as const)
    .filter(([, value]) => value)
  if (!values.length) return null
  return (
    <span className="view-card-values">
      {values.map(([name, value]) => (
        <span key={name} title={columnLabel(name, tasks)}>
          {value}
        </span>
      ))}
    </span>
  )
}

/** Keeps an event away from the card around an element. */
export const stop = (event: SyntheticEvent) => event.stopPropagation()

/** A click on a card opens its note, unless it was for something on the card. */
export const opensNote =
  (row: ViewRow, { doc, onLink }: ViewParts['props']) =>
  (event: MouseEvent) => {
    event.stopPropagation()
    if ((event.target as Element).closest('button, input')) return
    if (window.getSelection()?.isCollapsed !== false)
      onLink(relative(doc.path, row.entry.path), false, doc.path)
  }
