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

/** The same within a sentence, such as "Deleted today". */
export function dayInText(at: string) {
  const when = day(at)
  return when === 'Today' || when === 'Yesterday' ? when.toLowerCase() : when
}

/** The part of a list by date that a date belongs to: its day, the last week, or its month. */
export function period(at: string) {
  const date = new Date(at)
  const days = daysAgo(date)
  if (days < 2) return day(at)
  if (days < 7) return 'Last 7 days'
  return date.toLocaleDateString(undefined, { month: 'long', year: thisYear(date) ? undefined : 'numeric' })
}

const timeOfDay = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
/** The time of a day, for a list that has the day above it. */
export const clock = (at: string) => timeOfDay.format(new Date(at))

const exact = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
/** The date and the time in full, for a tooltip. */
export const fullDate = (at: string | number) => exact.format(new Date(at))

/** A time as people say it, in the time zone of this device: "tomorrow at 8:00". */
export function moment(at: string, now = new Date()) {
  const date = new Date(at)
  // Something else can have written it, such as another program into a comment.
  if (Number.isNaN(date.getTime())) return ''
  const days = Math.round((midnight(date) - midnight(now)) / 86_400_000)
  const near = ['yesterday', 'today', 'tomorrow'][days + 1]
  const day =
    near ??
    date.toLocaleDateString(undefined, {
      ...(Math.abs(days) < 7 ? { weekday: 'long' } : { month: 'long', day: 'numeric' }),
      year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',
    })
  return `${day} at ${timeOfDay.format(date)}`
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
