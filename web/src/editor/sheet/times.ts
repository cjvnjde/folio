import { Model } from '@ironcalc/wasm'
import { isDateFormat, kinds } from './values'

// Dates and times as someone types them. The engine reads dates alone, and writes a date as it
// shows, so that 17 Nov would lose its year when it is edited.

const seconds = 24 * 60 * 60
const clock = /^(?:(\S.*?)[ T]+)?(\d{1,2}):([0-5]\d)(?::([0-5]\d))?(?:\s*([ap])\.?m\.?)?$/i

/** How each locale writes a date with all of its year, in an order that it also reads. */
const written: Record<string, (day: string, month: string, year: string) => string> = {
  en: (day, month, year) => `${Number(month)}/${Number(day)}/${year}`,
  de: (day, month, year) => `${day}.${month}.${year}`,
}
const withSlashes = (day: string, month: string, year: string) => `${day}/${month}/${year}`

let scratch: Model | undefined
/** The day of a date, if the text is one. */
function dayOf(text: string, locale: string) {
  scratch ??= new Model('scratch', 'en', 'UTC', 'en')
  if (scratch.getLocale() !== locale) scratch.setLocale(locale)
  scratch.setUserInput(0, 1, 1, text)
  const isDay =
    scratch.getCellType(0, 1, 1) === kinds.number && isDateFormat(scratch.getCellStyle(0, 1, 1).style.num_fmt)
  scratch.updateRangeStyle({ sheet: 0, row: 1, column: 1, width: 1, height: 1 }, 'num_fmt', 'general')
  const day = isDay ? Number(scratch.getCellContent(0, 1, 1)) : undefined
  scratch.rangeClearAll(0, 1, 1, 1, 1)
  return day
}

/** What a time is as a number, also after a date, and the format that shows it. */
export function timeOf(text: string, locale: string) {
  const found = clock.exec(text.trim())
  if (!found) return
  const [, date, hours, minutes, rest, half] = found
  let hour = Number(hours)
  if (half ? hour < 1 || hour > 12 : hour > 23) return
  if (half) hour = (hour % 12) + (half.toLowerCase() === 'p' ? 12 : 0)
  const day = date === undefined ? 0 : dayOf(date, locale)
  if (day === undefined) return
  const format = (half ? 'h' : 'hh') + ':mm' + (rest ? ':ss' : '') + (half ? ' AM/PM' : '')
  const time = (hour * 60 * 60 + Number(minutes) * 60 + Number(rest ?? 0)) / seconds
  return { number: day + time, format: date === undefined ? format : 'yyyy-mm-dd ' + format }
}

/** A number as it is typed in a locale. */
export const numberText = (number: number, locale: string) =>
  /^(?:de|fr|es|it)/.test(locale) ? String(number).replace('.', ',') : String(number)

/** A date or time with everything that it says, so that it is the same when it is typed again. */
export function dateText(number: number, locale: string) {
  let day = Math.floor(number)
  let time = Math.round((number - day) * seconds)
  // Anything between two seconds has no other way to write it.
  if (number < 0 || Math.abs((number - day) * seconds - time) > 0.01) return numberText(number, locale)
  if (time === seconds) [day, time] = [day + 1, 0]
  const two = (part: number) => String(part).padStart(2, '0')
  const parts: string[] = []
  // Before the first of March 1900, spreadsheets count a day that never was.
  if (day && day < 61) return numberText(number, locale)
  if (day) {
    const [year, month, date] = new Date(Date.UTC(1899, 11, 30 + day)).toISOString().slice(0, 10).split('-')
    parts.push((written[locale] ?? withSlashes)(date, month, year))
  }
  if (time || !day) {
    const rest = time % 60
    parts.push(
      `${two(Math.floor(time / 3600))}:${two(Math.floor(time / 60) % 60)}${rest ? `:${two(rest)}` : ''}`,
    )
  }
  return parts.join(' ')
}

const monthOf = (day: number) => {
  const date = new Date(Date.UTC(1899, 11, 30 + Math.floor(day)))
  return { months: date.getUTCFullYear() * 12 + date.getUTCMonth(), date: date.getUTCDate() }
}
/** The same day some months later, or the last one of a shorter month. */
function later(day: number, months: number) {
  const { months: from, date } = monthOf(day)
  const last = new Date(Date.UTC(0, from + months + 1, 0)).getUTCDate()
  const time = day - Math.floor(day)
  const target = new Date(0)
  target.setUTCFullYear(0, from + months, Math.min(date, last))
  return Math.round((target.getTime() - Date.UTC(1899, 11, 30)) / (seconds * 1000)) + time
}

/**
 * How dates go on, as in Google Sheets: with the same number of days or months between them, and a
 * day or hour later after a single one. Without a pattern they start again.
 */
export function nextDates(dates: number[]): (at: number) => number {
  const [first, second] = dates
  const count = dates.length
  if (count === 1) return (at) => first + at * (first < 1 ? 1 / 24 : 1)
  const all = dates.map((date) => ({ day: date, ...monthOf(date) }))
  const months = all[1].months - all[0].months
  const isMonthly =
    first >= 61 &&
    months !== 0 &&
    all.every(
      ({ months: month, date, day }, i) =>
        month - all[0].months === i * months && (date === all[0].date || day === later(first, i * months)),
    )
  if (isMonthly) return (at) => later(first, at * months)
  const step = second - first
  if (dates.every((date, i) => Math.abs(date - first - i * step) < 1e-6)) return (at) => first + at * step
  return (at) => dates[((at % count) + count) % count]
}

const styles = ['long', 'short'] as const
/** The names of the days and months, in full and short. */
function calendarNames(locale: string) {
  const names = (count: number, options: Intl.DateTimeFormatOptions, date: (at: number) => number) => {
    const calendar = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' })
    return Array.from({ length: count }, (_, at) => calendar.format(date(at)).replace(/\.$/, ''))
  }
  return styles.flatMap((style) => [
    names(7, { weekday: style }, (day) => Date.UTC(2024, 0, 1 + day)),
    names(12, { month: style }, (month) => Date.UTC(2024, month)),
  ])
}

/**
 * How a single text goes on, as in Google Sheets: Lesson 2 after Lesson 1, and Tuesday after
 * Monday. The engine knows how two of them do.
 */
export function nextTexts(text: string, locale: string): ((at: number) => string) | undefined {
  const [, words, number] = /^(.*\p{L}.*?)(\d{1,15})$/su.exec(text) ?? []
  if (number) return (at) => words + String(Math.abs(Number(number) + at)).padStart(number.length, '0')
  const lower = text.toLowerCase()
  for (const names of [...calendarNames(locale), ...calendarNames('en')]) {
    const first = names.findIndex((name) => name.toLowerCase() === lower)
    if (first < 0) continue
    return (at) => {
      const name = names[(((first + at) % names.length) + names.length) % names.length]
      return text === lower ? name.toLowerCase() : text === text.toUpperCase() ? name.toUpperCase() : name
    }
  }
}
