import type { Activity } from '../../api'
import type { Pending } from './pageState'

/** The steps of long work, if the assistant made a plan. */
export const planOf = (did: Activity[] = []) => did.find(({ kind }) => kind === 'plan')?.steps

export const withoutPlan = (did: Activity[] = []) => did.filter(({ kind }) => kind !== 'plan')

/** The plan while it says more than the answer. That ends the last step, so the plan makes room for it. */
export function openPlan({ activity, stream }: Pending) {
  const steps = planOf(activity)
  return stream && steps?.every(({ status }) => status !== 'pending') ? undefined : steps
}

/** Which step of its plan the assistant is at, counted from 1, and how many there are. */
export function stepOf({ activity }: Pending) {
  const steps = planOf(activity)
  if (!steps?.length) return
  const at = steps.findIndex(({ status }) => status === 'in_progress')
  // Between two steps, the next one counts.
  const next = at < 0 ? steps.findIndex(({ status }) => status === 'pending') : at
  return { step: next < 0 ? steps.length : next + 1, of: steps.length }
}

/** Whether the assistant can't go on without the owner. */
export const waits = ({ question, progress }: Pending) => !!question && !progress

/** What the assistant is doing, in a word or two. */
export const doing = (pending: Pending) =>
  waits(pending) ? 'Waiting for your answer' : pending.progress || (pending.stream ? 'Writing…' : 'Thinking')
