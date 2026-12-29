import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import type { Entry } from '../api'
import { useSideways } from '../ui/useSideways'
import { headerLabel } from '../vault/titles'

/**
 * What was opened from the chat beside the page, in the bar above. The open one has its title and
 * its menu here, as it has them on its own.
 */
export function ChatNotes({
  notes,
  active,
  open,
  leave,
  children,
}: {
  notes: Entry[]
  active: string
  open: (id: string) => void
  /** Takes one out of the row. */
  leave: (id: string) => void
  /** The title and the menu of the open one. */
  children: ReactNode
}) {
  const row = useSideways<HTMLDivElement>(notes.length, active)
  return (
    <nav className="chat-notes" aria-label="Notes of this chat">
      <div className="sideways" ref={row}>
        {notes.map((entry) => {
          const { id } = entry
          const name = headerLabel(entry)
          const isActive = id === active
          return (
            <div key={id} className="chat-note" aria-current={isActive || undefined}>
              {isActive ? (
                children
              ) : (
                <button className="file-title" title={name} onClick={() => open(id)}>
                  {name}
                </button>
              )}
              <button
                className="icon chat-note-close"
                aria-label={`Close ${name}`}
                title="Close"
                onClick={() => leave(id)}
              >
                <X />
              </button>
            </div>
          )
        })}
      </div>
    </nav>
  )
}
