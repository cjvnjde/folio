import dayjs, { type Dayjs } from 'dayjs'
import type { Summaries, ViewRow } from './views'

const written = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?=$|[T ])/

/** The day that a value begins with. A time can follow it. */
export function dayIn(value: string) {
  const day = written.exec(value)?.[0]
  // There is no 30 February.
  return day && dayjs(day).format('YYYY-MM-DD') === day ? day : undefined
}

// The last edit is a moment, which has another day and time in each zone.
const local = ({ data }: ViewRow, name: string) => {
  const value = data.get(name) ?? ''
  return name === 'edited' && /T.*Z$/.test(value) ? dayjs(value).format('YYYY-MM-DDTHH:mm') : value
}

/** The day of a row, by the property that the calendar uses. */
export const dayOf = (row: ViewRow, name: string) => dayIn(local(row, name))

/** The time of a row on its day, or nothing. */
export const timeOf = (row: ViewRow, name: string) => timeIn(local(row, name))

/** The time in a value such as 2027-01-08T09:30, or nothing. */
export const timeIn = (value: string) => /^[\d-]{10}[T ](\d\d:\d\d)/.exec(value)?.[1] ?? ''

/** The same time on another day. */
export const onDay = (value: string, day: string) => (dayIn(value) ? day + value.slice(10) : day)

/** The properties with dates, the most used one first. */
export function datesOf(notes: Summaries) {
  const counts = new Map<string, number>()
  for (const { fields } of notes.values())
    for (const [name, value] of fields) if (dayIn(value)) counts.set(name, (counts.get(name) ?? 0) + 1)
  return [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)!)
}

interface WeekInfo {
  firstDay: number
}

/** The day that a week starts with here: 0 for Sunday, 1 for Monday. */
export function firstWeekday(language = navigator.language) {
  // Browsers have it as a function or as a value, or not yet.
  const locale = new Intl.Locale(language) as { getWeekInfo?: () => WeekInfo; weekInfo?: WeekInfo }
  return (locale.getWeekInfo?.() ?? locale.weekInfo ?? { firstDay: 1 }).firstDay % 7
}

/** All days that a page of a calendar shows: whole weeks around a month. */
export function daysAround(month: Dayjs, first = firstWeekday()) {
  const start = month.startOf('month')
  const before = (start.day() - first + 7) % 7
  const weeks = Math.ceil((before + start.daysInMonth()) / 7)
  return Array.from({ length: weeks * 7 }, (_, i) => start.add(i - before, 'day'))
}

/** The months of a year. */
export const pageOfMonths = (year: number) => Array.from({ length: 12 }, (_, i) => dayjs(new Date(year, i)))

/** The twelve years with this one, on a page of years to choose from. The first page is around today. */
export function pageOfYears(year: number) {
  const first = dayjs().year() - 5
  const start = first + Math.floor((year - first) / 12) * 12
  return Array.from({ length: 12 }, (_, i) => dayjs(new Date(start + i, 0)))
}

/** How many rows a day, a month or a year has, for a screen reader. */
export const entries = (count: number) => `${count || 'no'} ${count === 1 ? 'entry' : 'entries'}`

export const format = (day: Dayjs, options: Intl.DateTimeFormatOptions) =>
  day.toDate().toLocaleDateString(undefined, options)

/** A day in a sentence, such as 24 December. The year is only there if it is another one. */
export const dayName = (day: string) => {
  const date = dayjs(day)
  const year = date.isSame(dayjs(), 'year') ? undefined : 'numeric'
  return format(date, { day: 'numeric', month: 'long', year })
}
