import type { MouseEvent, SyntheticEvent } from 'react'
import { relative } from '../../vault/paths'
import type { ViewParts } from './DynamicView'
import { namedValue, RowContent } from './RowParts'
import { columnLabel, type ViewRow } from './views'

type Props = { row: ViewRow } & Pick<ViewParts, 'settings' | 'props' | 'actions'>

/** The title of a card: the name of the note, or a task with its checkbox. */
export const CardTitle = (view: Props) => (
  <RowContent {...view} name={view.settings.tasks ? 'task' : 'note'} index={0} />
)

/** The chosen columns on a card, without those that are empty or that it shows in another way. */
export function CardValues({ row, settings, seen }: Props & { seen: string[] }) {
  const { columns, tasks } = settings
  const hidden = [...seen, ...(tasks ? ['task', 'done'] : ['note'])]
  const values = [...new Set(columns)]
    .filter((name) => !hidden.includes(name))
    .map((name) => [name, namedValue(row, name, tasks)] as const)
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
