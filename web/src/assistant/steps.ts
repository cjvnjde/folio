import type { Activity } from '../api'

/** The steps of long work, if the assistant made a plan. */
export const planOf = (did: Activity[] = []) => did.find(({ kind }) => kind === 'plan')?.steps

export const withoutPlan = (did: Activity[] = []) => did.filter(({ kind }) => kind !== 'plan')
