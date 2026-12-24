import { Popover } from '@base-ui/react/popover'
import { FileDiff } from 'lucide-react'
import type { ProposedEdit } from '../api'
import { BackCloses } from '../ui/BackCloses'

interface Props {
  edits: ProposedEdit[]
  /** The side of the answer that the button is on. */
  align: 'start' | 'end'
  onMenu?: (open: boolean) => void
}

/** The button at an answer that shows what it changed in the note. */
export function ShowEdits({ edits, align, onMenu }: Props) {
  return (
    <Popover.Root onOpenChange={onMenu}>
      <Popover.Trigger className="ai-show-edits" aria-label="Show changes" title="Show changes">
        <FileDiff size={15} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          className="ai-menu-anchor"
          align={align}
          sideOffset={5}
          collisionPadding={8}
          // In the right panel, the other side of the button is the note.
          collisionAvoidance={{ align: 'shift' }}
        >
          <Popover.Popup className="menu ai-edits" aria-label="Changes">
            {edits.map(({ from, expected, replacement }) => (
              <div key={from}>
                {expected && <del>{expected}</del>}
                {replacement && <ins>{replacement}</ins>}
              </div>
            ))}
            <BackCloses />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** Below the last answer, when the note had changed and nothing in it could be edited. */
export function NotEdited({ reuse }: { reuse: () => void }) {
  return (
    <section className="ai-changes row" aria-label="Assistant changes">
      <span role="status">The text changed. No edits applied.</span>
      <button onClick={reuse}>Reuse request</button>
    </section>
  )
}
