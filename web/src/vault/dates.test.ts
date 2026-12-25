import { expect, it, vi } from 'vitest'
import { dateLabel, day, isDate, period } from './dates'

it('writes a date and its time in the way of the language here', () => {
  const day = new Date(2026, 11, 30, 9, 30)
  const date = day.toLocaleString(undefined, { dateStyle: 'medium' })
  const time = day.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  expect(dateLabel('2026-12-30')).toBe(date)
  // The time is the one in the note, also if it is for another zone.
  for (const end of ['', ':00', ':00.000Z', '+05:00', ':00 -0800'])
    expect(dateLabel('2026-12-30T09:30' + end)).toBe(time)
  expect(dateLabel('2026-12-30 09:30')).toBe(time)
})

it('leaves all other text as it is', () => {
  for (const text of ['', 'soon', '2026', '2026-12', '2026-12-30 at noon', '2026-12-30T09:30 or later']) {
    expect(isDate(text)).toBe(false)
    expect(dateLabel(text)).toBe(text)
  }
  for (const text of ['2026-02-30', '2026-13-01', '2026-12-30T25:00']) expect(dateLabel(text)).toBe(text)
})

it('tells how long ago a day was, by the calendar', () => {
  vi.useFakeTimers({ now: new Date(2026, 2, 3, 0, 5) })
  const at = (...date: [number, number, number, number]) => new Date(...date).toISOString()
  const month = (year: number, index: number, options: Intl.DateTimeFormatOptions = {}) =>
    new Date(year, index).toLocaleDateString(undefined, { month: 'long', ...options })
  expect(day(at(2026, 2, 3, 0))).toBe('Today')
  expect(day(at(2026, 2, 2, 23))).toBe('Yesterday')
  expect(period(at(2026, 2, 2, 1))).toBe('Yesterday')
  expect(period(at(2026, 2, 1, 23))).toBe('Last 7 days')
  expect(period(at(2026, 1, 25, 1))).toBe('Last 7 days')
  expect(period(at(2026, 1, 24, 23))).toBe(month(2026, 1))
  expect(period(at(2025, 11, 31, 12))).toBe(month(2025, 11, { year: 'numeric' }))
  vi.useRealTimers()
})
