import type { ReactNode } from 'react'
import { X } from 'lucide-react'

// The top of every side panel. Its own actions stand before the close button.
export function PanelHeader({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children?: ReactNode
}) {
  const label = 'Close ' + title.toLowerCase()
  return (
    <div className="review-header row">
      <h2>{title}</h2>
      {children}
      <button className="icon" title={label} aria-label={label} onClick={close}>
        <X />
      </button>
    </div>
  )
}
