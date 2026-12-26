import { Popover } from '@base-ui/react/popover'
import { FileDiff } from 'lucide-react'
import type { ProposedEdit } from '../api'
import { BackCloses } from '../ui/BackCloses'

/** What an answer took out of the note, and what came in its place. */
export function Changes({ edits }: { edits: ProposedEdit[] }) {
  return edits.map(({ from, expected, replacement }) => (
    <div key={from}>
      {expected && <del>{expected}</del>}
      {replacement && <ins>{replacement}</ins>}
    </div>
  ))
}

/**
 * The button at an answer to a comment that shows what it changed in the note. In a
 * chat, that is in the list of what the assistant did.
 */
export function ShowEdits({ edits }: { edits: ProposedEdit[] }) {
  return (
    <Popover.Root>
      <Popover.Trigger className="ai-show-edits" aria-label="Show changes" title="Show changes">
        <FileDiff size={15} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          className="ai-menu-anchor"
          align="end"
          sideOffset={5}
          collisionPadding={8}
          // In the right panel, the other side of the button is the note.
          collisionAvoidance={{ align: 'shift' }}
        >
          <Popover.Popup className="menu ai-edits" aria-label="Changes">
            <Changes edits={edits} />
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
