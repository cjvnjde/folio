import { Model } from '@ironcalc/wasm'
import type { Value } from './sheetFile'

// What is in a cell, between the file and the engine.

const daySeconds = 24 * 60 * 60
const start = Date.UTC(1899, 11, 30)
/** The first of March 1900. Spreadsheets count a day before it that never was. */
const earliest = 61
/** The last day of the year 9999. */
const latest = 2_958_465
/** A number with so many days is a date, and no length of time, also where only the time shows. */
const longest = 10_000

/** The letters of a format that stand for a part of a date or a time. */
const letters = (format: string) =>
  format.replace(/"[^"]*"|\\.|\[(?!h+\]|m+\]|s+\])[^\]]*\]|general/gi, '').toLowerCase()
/** Whether numbers show as dates or times with a format. */
export const isDateFormat = (format = '') => /[dymhs]/.test(letters(format))
/** Whether the day is a part of them. Months and minutes have the same letter. */
const showsDay = (format: string) =>
  /[dym]/.test(letters(format).replace(/[hs]+[^a-z]*m+|m+[^a-z]*s+|[ap]m?\/[ap]m?/g, ''))

// 2026-11-17, 14:30, 14:30:05 or 2026-11-17 14:30
const moment = /^(?:(\d{4})-(\d{2})-(\d{2}))?(?:(^| )([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?)?$/
const two = (part: number) => String(part).padStart(2, '0')

/** The number of a date or a time in the file, which has them as people write them, and its format. */
export function momentOf(text: string) {
  const found = text ? moment.exec(text) : undefined
  if (!found) return
  const [, year, month, date, , hour, minute, second] = found
  let number = 0
  if (year) {
    const day = new Date(Date.UTC(Number(year), Number(month) - 1, Number(date)))
    number = (day.getTime() - start) / (daySeconds * 1000)
    // The 31st of a month that has no such day.
    if (day.getUTCDate() !== Number(date) || number < earliest) return
  }
  if (hour) number += (Number(hour) * 3600 + Number(minute) * 60 + Number(second ?? 0)) / daySeconds
  const format = [year && 'yyyy-mm-dd', hour && (second ? 'hh:mm:ss' : 'hh:mm')].filter(Boolean).join(' ')
  return { number, format }
}

/** What the engine knows about a cell. */
export const kinds = { number: 1, text: 2, boolean: 4, error: 16 }

// Anything else is the same text in every sheet.
const unclear = /^[\s\d'=+\-@#.,(%]|^\p{Sc}|^(?:true|false)$/iu

/** Tells whether a text stays one when it is typed. */
export function textCheck() {
  let scratch: Model | undefined
  return {
    isSafe: (text: string) => {
      if (!unclear.test(text)) return true
      if (momentOf(text)) return false
      scratch ??= new Model('scratch', 'en', 'UTC', 'en')
      scratch.setUserInput(0, 1, 1, text)
      const same = scratch.getCellType(0, 1, 1) === kinds.text && scratch.getCellContent(0, 1, 1) === text
      scratch.rangeClearAll(0, 1, 1, 1, 1)
      return same
    },
    end: () => scratch?.free(),
  }
}

/** How a number is written in the file. One that shows as a date or a time is one there too. */
export function numberValue(content: string, format = ''): Value {
  const number = Number(content)
  if (!Number.isFinite(number)) return content
  if (!isDateFormat(format)) return number
  const day = Math.floor(number + 1e-9)
  const time = Math.round((number - day) * daySeconds)
  const hasDay = showsDay(format) || day >= longest
  if (hasDay ? day < earliest || number >= latest + 1 : day !== 0) return number
  // Anything between two seconds has no other way to write it.
  if (Math.abs(day + time / daySeconds - number) > 1e-9 || time === daySeconds) return number
  const date = hasDay && new Date(start + day * daySeconds * 1000).toISOString().slice(0, 10)
  const clock = [Math.floor(time / 3600), Math.floor(time / 60) % 60, ...(time % 60 ? [time % 60] : [])]
  return [date, (time || !hasDay) && clock.map(two).join(':')].filter(Boolean).join(' ')
}

/** What to type for a value of the file, in English. */
export const typed = (value: Value) =>
  typeof value === 'string' ? value : typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : String(value)
