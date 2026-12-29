import type { ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { ChevronRight } from 'lucide-react'
import { readState } from '../../sync/appState'
import { useAppState } from '../../sync/useAppState'
import type { ShownGroup, ViewParts } from './DynamicView'
import { glide } from '../parts/glide'
import { groupLabel } from './views'

const names = (kept: unknown) => (Array.isArray(kept) ? kept.map(String) : [])

/** Which groups are closed. That is the same on all devices, as it is for headings. */
export function useClosed({ props, settings, box }: ViewParts) {
  const key = `groups:${props.doc.id}`
  const [closed, setClosed] = useAppState(key, names)
  const idOf = (value: string) => `${settings.group}: ${value}`
  return {
    isClosed: (value: string) => closed.includes(idOf(value)),
    toggle: (value: string) => {
      // Another view of the note can have closed some too.
      const next = new Set(names(readState(key)))
      if (!next.delete(idOf(value))) next.add(idOf(value))
      glide(box, () => flushSync(() => setClosed([...next])))
    },
  }
}

/** The name of a group, which opens and closes it. */
export function GroupName({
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
export const filled = (groups: ShownGroup[]) => groups.filter(({ count }) => count)

/** One block of rows after the other, each with the name of its group. */
export function Sections({
  groups,
  view,
  children,
}: {
  groups: ShownGroup[]
  view: ViewParts
  children: (group: ShownGroup) => ReactNode
}) {
  const { settings } = view
  const { isClosed, toggle } = useClosed(view)
  if (!settings.group) return children(groups[0])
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
      {!isClosed(group.value) && children(group)}
    </section>
  ))
}
