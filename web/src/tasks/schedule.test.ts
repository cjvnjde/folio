import { describe, expect, it } from 'vitest'
import { readSchedule, writeSchedule } from './schedule'

describe('a schedule in the dialog', () => {
  // The sentences are those of internal/schedule/schedule_test.go.
  it.each([
    ['Every day at 8:00', { rhythm: 'daily', time: '08:00' }],
    ['Every weekday at 12:00', { rhythm: 'workdays', time: '12:00' }],
    ['Every Sunday at 0:00', { rhythm: 'weekly', days: ['Sunday'], time: '00:00' }],
    ['Every Monday, Friday, Saturday and Sunday at 9:05', { rhythm: 'weekly', time: '09:05' }],
    ['Every month on the 1st at 7:30', { rhythm: 'monthly', date: '1st', time: '07:30' }],
    ['Every month on the 22nd at 7:30', { rhythm: 'monthly', date: '22nd' }],
    ['Every month on the last day at 18:00', { rhythm: 'monthly', date: 'last day' }],
    ['Every hour', { rhythm: 'often', every: 'hour' }],
    ['Every 6 hours', { rhythm: 'often', every: '6 hours' }],
    ['Every 30 minutes', { rhythm: 'often', every: '30 minutes' }],
    // More than the fields can tell stays as it is.
    ['Every weekday at 8:00 and 17:30', { rhythm: 'words' }],
    ['Every month on the 2nd, 11th and 15th at 7:30', { rhythm: 'words' }],
    ['Sometimes', { rhythm: 'words' }],
  ])('reads %s and writes the same', (sentence, fields) => {
    const schedule = readSchedule(sentence)
    expect(schedule).toMatchObject(fields)
    expect(writeSchedule(schedule)).toBe(sentence[0].toLowerCase() + sentence.slice(1))
  })

  it('starts with every day in the morning', () => {
    expect(writeSchedule(readSchedule(''))).toBe('every day at 8:00')
  })

  it('says nothing until it is complete', () => {
    const schedule = readSchedule('')
    expect(writeSchedule({ ...schedule, time: '' })).toBe('')
    expect(writeSchedule({ ...schedule, rhythm: 'weekly', days: [] })).toBe('')
    expect(writeSchedule({ ...schedule, rhythm: 'words', words: ' ' })).toBe('')
  })
})
