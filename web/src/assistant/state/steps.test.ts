import { expect, it } from 'vitest'
import type { StepStatus } from '../../api'
import type { Pending } from './pageState'
import { doing, openPlan, stepOf } from './steps'

const pending = (statuses: StepStatus[] | undefined, more: Partial<Pending> = {}): Pending => ({
  ai: true,
  user: { id: 'a-user', author: 'user', text: 'Films', at: '' },
  controller: new AbortController(),
  activity: statuses && [
    { kind: 'plan', text: 'Plan', steps: statuses.map((status, i) => ({ step: `${i}`, status })) },
  ],
  ...more,
})

it('counts the step that the assistant is at', () => {
  const at = (...statuses: StepStatus[]) => stepOf(pending(statuses))?.step
  expect(at('in_progress', 'pending', 'pending')).toBe(1)
  expect(at('completed', 'in_progress', 'pending')).toBe(2)
  // Between two steps, and after the last one.
  expect(at('completed', 'pending', 'pending')).toBe(2)
  expect(at('completed', 'completed')).toBe(2)
  expect(stepOf(pending(['completed', 'in_progress', 'pending']))?.of).toBe(3)
  expect(stepOf(pending(undefined))).toBeUndefined()
  expect(stepOf(pending([]))).toBeUndefined()
})

it('makes room for the answer once the plan is at its last step', () => {
  expect(openPlan(pending(['completed', 'in_progress']))).toHaveLength(2)
  expect(openPlan(pending(['completed', 'pending'], { stream: 'So' }))).toHaveLength(2)
  expect(openPlan(pending(['completed', 'in_progress'], { stream: 'So' }))).toBeUndefined()
})

it('says what the assistant does, or that it waits', () => {
  const question = { id: 'q' } as Pending['question']
  expect(doing(pending(undefined))).toBe('Thinking')
  expect(doing(pending(undefined, { stream: 'So' }))).toBe('Writing…')
  expect(doing(pending(undefined, { stream: 'So', progress: 'Reading a note…' }))).toBe('Reading a note…')
  expect(doing(pending(undefined, { question }))).toBe('Waiting for your answer')
})
