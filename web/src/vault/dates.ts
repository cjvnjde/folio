import type { Entry } from '../api'

// A copy of the vault from an older version of Folio has no dates until the next sync.
const time = (date?: string) => Date.parse(date ?? '') || 0

/** When somebody last changed the content of a file, in milliseconds, or 0 if nobody knows. */
export const editTime = (entry: Entry) => time(entry.editedAt)
/** When an entry went to the trash. */
export const deletionTime = (entry: Entry) => time(entry.deletedAt)

/** Puts the last one first. */
export const newestFirst = (a: Entry, b: Entry) => editTime(b) - editTime(a)

const midnight = (date: Date) => new Date(date).setHours(0, 0, 0, 0)
/** How many days ago it was, by the calendar. */
const daysAgo = (date: Date) => Math.round((midnight(new Date()) - midnight(date)) / 86_400_000)
const thisYear = (date: Date) => date.getFullYear() === new Date().getFullYear()

/** The day of a date, as people say it. */
export function day(at: string) {
  const date = new Date(at)
  const days = daysAgo(date)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return date.toLocaleDateString(undefined, {
    month: 'long',
    day: 'numeric',
    year: thisYear(date) ? undefined : 'numeric',
  })
}

/** The part of a list by date that a date belongs to: its day, the last week, or its month. */
export function period(at: string) {
  const date = new Date(at)
  const days = daysAgo(date)
  if (days < 2) return day(at)
  if (days < 7) return 'Last 7 days'
  return date.toLocaleDateString(undefined, { month: 'long', year: thisYear(date) ? undefined : 'numeric' })
}

// A day, maybe with a time. A calendar reads the time as it is written too, in any zone.
const written = /^(\d{4}-\d\d-\d\d)(?:[T ](\d\d:\d\d)(?::[\d.]+)?(?: ?(?:Z|[+-][\d:]+))?)?$/
const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const timeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
})

/** Whether the value of a property is a date, such as 2026-12-30 or 2026-12-30T09:30. */
export const isDate = (value: string) => written.test(value)

/** The value of a property as people read it: a date in the way of their language. */
export function dateLabel(value: string) {
  const [, day, time] = written.exec(value) ?? []
  if (!day) return value
  const date = new Date(`${day}T${time ?? '00:00'}Z`)
  // There is no 30 February.
  if (date.getUTCDate() !== Number(day.slice(8))) return value
  return (time ? timeFormat : dayFormat).format(date)
}
