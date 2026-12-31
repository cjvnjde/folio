import type { ReactNode } from 'react'
import type { useExit } from '../ui/useExit'
import { panelClass, panelTitle, type PagePanel } from './panels'
import { PanelResize } from './PanelResize'

const reviewSize = { edge: 'left', fallback: 306, min: 260, max: 560, variable: '--review-width' } as const
function panelSize(kind: PagePanel) {
  if (kind === 'Contents')
    return { edge: 'right', fallback: 248, min: 200, max: 420, variable: '--outline-width' } as const
  if (kind !== 'Chat') return reviewSize
  const fallback = Math.min(510, Math.max(346, window.innerWidth * 0.32))
  return { edge: 'left', fallback, min: 320, max: 900, variable: '--chat-width' } as const
}

/** A panel beside the page, for screens with room for both. */
export function SidePanel({
  kind,
  panel,
  still,
  width,
  onResize,
  children,
}: {
  kind: PagePanel
  panel: Pick<ReturnType<typeof useExit>, 'ref' | 'inert'>
  /** Appears or leaves without a slide animation (e.g. when switching notes). */
  still?: boolean
  // Without one it has its default width.
  width?: number
  onResize: (width?: number) => void
  children?: ReactNode
}) {
  const title = panelTitle(kind)
  return (
    <aside
      className={`context ${panelClass(kind)}${still ? ' is-still' : ''}`}
      ref={panel.ref}
      aria-label={title}
      inert={panel.inert}
    >
      {children}
      <PanelResize label={title.toLowerCase()} width={width} save={onResize} {...panelSize(kind)} />
    </aside>
  )
}
