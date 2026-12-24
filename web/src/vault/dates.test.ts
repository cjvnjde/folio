import { expect, it } from 'vitest'
import { dateLabel, isDate } from './dates'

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
