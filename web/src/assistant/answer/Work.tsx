import { useRef } from 'react'
import { ChevronRight } from 'lucide-react'
import type { Entry } from '../../api'
import { DidList } from './Did'
import type { Pending } from '../state/pageState'
import { Plan } from './Plan'
import { doing, planOf, stepOf, waits, withoutPlan } from '../state/steps'
import { useFollowLog } from './useFollowLog'

// What the assistant does, wherever its chat is not open. It looks as in the chat.

/** What it is doing, in a word or two, and how far it is once it has a plan. */
export function Doing({ pending }: { pending: Pending }) {
  return (
    <span className={waits(pending) ? 'ai-doing' : 'ai-doing is-busy'} role="status">
      {doing(pending)}
    </span>
  )
}

export function Step({ pending }: { pending: Pending }) {
  const at = stepOf(pending)
  return (
    at && (
      <span className="ai-step" role="img" aria-label={`Step ${at.step} of ${at.of}`}>
        {at.step} of {at.of}
      </span>
    )
  )
}

/** The line above the field of a chat that is folded. A click opens the list below it, or the chat while there is none. */
export function WorkLine({
  pending,
  listed,
  list,
  openChat,
}: {
  pending: Pending
  listed: boolean
  list: (open: boolean) => void
  openChat: () => void
}) {
  const more = !!pending.activity?.length
  return (
    <button
      className="ai-menu-trigger ai-work-line"
      aria-expanded={more ? listed : undefined}
      // The caret stays in the note.
      onMouseDown={(event) => event.preventDefault()}
      onClick={more ? () => list(!listed) : openChat}
    >
      <Doing pending={pending} />
      {more && <ChevronRight size={13} />}
    </button>
  )
}

/** What it did so far, and its plan. The end stays in view until somebody scrolls up. */
export function WorkList({ pending, entries }: { pending: Pending; entries: Entry[] }) {
  const log = useRef<HTMLDivElement>(null)
  useFollowLog(log, 'work', pending, undefined)
  const did = withoutPlan(pending.activity)
  // Here is no answer that could take the place of the plan.
  const steps = planOf(pending.activity)
  return (
    <div className="ai-work-list" ref={log}>
      {did.length > 0 && (
        <div className="ai-changes ai-did">
          <DidList items={did} entries={entries} />
        </div>
      )}
      {steps && <Plan steps={steps} />}
    </div>
  )
}
