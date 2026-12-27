import dayjs from 'dayjs'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Entry } from '../../api'
import {
  datesOf,
  dayIn,
  dayName,
  daysAround,
  firstWeekday,
  onDay,
  pageOfMonths,
  pageOfYears,
  timeIn,
} from './calendar'
import { summarize } from './views'

describe('dates in properties', () => {
  it('are a day, with or without a time', () => {
    expect(['2027-01-08', '2027-01-08T09:30', '2027-01-08 09:30:00'].map(dayIn)).toEqual(
      Array(3).fill('2027-01-08'),
    )
    const others = ['2027-13-08', '2027-1-8', 'on 2027-01-08', '2027-01-081', '']
    expect([...others, '2027-02-30', '2027-02-29T10:00'].map(dayIn)).toEqual(Array(7).fill(undefined))
    expect(dayIn('2028-02-29')).toBe('2028-02-29')
    expect(['2027-01-08', '2027-01-08T09:30', '2027-01-08 09:30:00'].map(timeIn)).toEqual([
      '',
      '09:30',
      '09:30',
    ])
    expect(onDay('2027-01-08T09:30', '2027-02-01')).toBe('2027-02-01T09:30')
    expect(onDay('2027-01-08', '2027-02-01')).toBe('2027-02-01')
    expect(onDay('soon', '2027-02-01')).toBe('2027-02-01')
  })

  it('finds the properties with dates', () => {
    const notes = new Map(
      ['due: 2027-01-08', 'when: 2027-01-08\ndue: later', 'when: 2027-01-08T10:00', 'status: Done'].map(
        (yaml, i) => [{ id: String(i) } as Entry, summarize(`---\n${yaml}\n---`, false)],
      ),
    )
    expect(datesOf(notes)).toEqual(['when', 'due'])
  })
})

describe('a month', () => {
  const days = (month: string, first: number) => {
    const all = daysAround(dayjs(month), first).map((day) => day.format('YYYY-MM-DD'))
    return [all[0], all.at(-1), all.length]
  }
  it('has whole weeks', () => {
    expect(days('2026-12-24', 1)).toEqual(['2026-11-30', '2027-01-03', 35])
    expect(days('2026-12-24', 0)).toEqual(['2026-11-29', '2027-01-02', 35])
    // The shortest one, and one that needs six weeks.
    expect(days('2027-02-10', 1)).toEqual(['2027-02-01', '2027-02-28', 28])
    expect(days('2027-05-01', 1)).toEqual(['2027-04-26', '2027-06-06', 42])
    // Nothing is lost or there twice when the clocks change.
    expect(new Set(daysAround(dayjs('2027-03-01'), 1).map((day) => day.format('MM-DD'))).size).toBe(35)
  })

  it('is one of twelve in a year, and the year one of twelve on a page', () => {
    vi.useFakeTimers({ now: new Date('2026-12-24T12:00') })
    onTestFinished(() => void vi.useRealTimers())
    expect(pageOfMonths(2027).map((one) => one.format('YYYY-MM-DD'))).toEqual(
      Array.from({ length: 12 }, (_, i) => `2027-${String(i + 1).padStart(2, '0')}-01`),
    )
    const years = (year: number) => {
      const all = pageOfYears(year).map((one) => one.year())
      return [all[0], all.at(-1), all.length]
    }
    // Every year is on one page only.
    expect([2021, 2026, 2032].map(years)).toEqual(Array(3).fill([2021, 2032, 12]))
    expect(years(2020)).toEqual([2009, 2020, 12])
    expect(years(2033)).toEqual([2033, 2044, 12])
  })

  it('starts the week as people do here', () => {
    expect([firstWeekday('de-DE'), firstWeekday('en-US')]).toEqual([1, 0])
  })

  it('names a day, with the year if that is not this one', () => {
    vi.useFakeTimers({ now: new Date('2026-12-24T12:00') })
    expect(dayName('2026-12-31')).not.toContain('2026')
    expect(dayName('2027-01-02')).toContain('2027')
    vi.useRealTimers()
  })
})
