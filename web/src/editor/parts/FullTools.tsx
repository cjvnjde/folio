import { Minimize2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { Tool } from './ToolButtons'

/** Tools that belong together. */
export const ToolGroup = ({ children }: { children: ReactNode }) => (
  <div className="full-group">{children}</div>
)

/** The toolbar of a file that covers the page of its note. The way back is always its last button. */
export function FullTools({
  label,
  leave,
  children,
  shelf,
  below,
}: {
  label: string
  leave: () => void
  children?: ReactNode
  /** The row that a button opens. */
  shelf?: ReactNode
  /** What floats below the toolbar. */
  below?: ReactNode
}) {
  return (
    <div className="full-top">
      <div className="full-tools">
        <div
          role="group"
          aria-label={label}
          className="edit-tools"
          // What is open keeps the focus, and with it its keys.
          onMouseDown={(event) => {
            if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
          }}
        >
          <div className="edit-row">
            {children}
            <ToolGroup>
              <Tool name="Back to the note" keys="Esc" icon={<Minimize2 />} act={leave} />
            </ToolGroup>
          </div>
          {shelf}
        </div>
      </div>
      {below}
    </div>
  )
}
