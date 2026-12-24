// A schedule as the dialog edits it. In a note it is a sentence, which the server
// reads: internal/schedule. This file knows only the sentences that the server writes
// itself, and leaves every other one to the owner as it is.

export type Rhythm = 'daily' | 'workdays' | 'weekly' | 'monthly' | 'often' | 'words'

export interface Schedule {
  rhythm: Rhythm
  /** As a time field has it, such as 08:00. */
  time: string
  /** The names of the days in a week. */
  days: string[]
  /** As in "on the 1st", or "last day". */
  date: string
  /** As in "every 2 hours". */
  every: string
  /** The sentence, for a schedule that the other fields can't tell. */
  words: string
}

export const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

const ordinal = new Intl.PluralRules('en', { type: 'ordinal' })
const endings: Partial<Record<Intl.LDMLPluralRule, string>> = { one: 'st', two: 'nd', few: 'rd' }
/** The days of a month that every month has, and its last one. */
export const dates = [
  ...Array.from({ length: 28 }, (_, i) => i + 1 + (endings[ordinal.select(i + 1)] ?? 'th')),
  'last day',
]

export const intervals = ['15 minutes', '20 minutes', '30 minutes', 'hour'].concat(
  [2, 3, 4, 6, 8, 12].map((hours) => `${hours} hours`),
)

const start: Schedule = {
  rhythm: 'daily',
  time: '08:00',
  days: ['Monday'],
  date: '1st',
  every: 'hour',
  words: '',
}

/** Reads a sentence of the server. Anything else becomes the owner's own words. */
export function readSchedule(sentence: string): Schedule {
  if (!sentence) return start
  const words = sentence[0].toLowerCase() + sentence.slice(1)
  const every = words.replace(/^every /, '')
  if (intervals.includes(every)) return { ...start, rhythm: 'often', every, words }
  const [, on, hour, minute] = /^every (.+) at (\d+):(\d\d)$/.exec(words) ?? []
  const read = { ...start, time: `${hour?.padStart(2, '0')}:${minute}`, words }
  if (on === 'day') return { ...read, rhythm: 'daily' }
  if (on === 'weekday') return { ...read, rhythm: 'workdays' }
  const date = on?.replace(/^month on the /, '')
  if (date !== on && dates.includes(date)) return { ...read, rhythm: 'monthly', date }
  const days = on?.split(/, | and /) ?? []
  if (days.length && days.every((day) => weekdays.includes(day))) return { ...read, rhythm: 'weekly', days }
  return { ...start, rhythm: 'words', words }
}

/** The sentence for a note. It is empty while something is missing. */
export function writeSchedule({ rhythm, time, days, date, every, words }: Schedule): string {
  if (rhythm === 'words') return words.trim()
  if (rhythm === 'often') return `every ${every}`
  if (!time) return ''
  const at = ` at ${time.replace(/^0/, '')}`
  if (rhythm === 'daily') return 'every day' + at
  if (rhythm === 'workdays') return 'every weekday' + at
  if (rhythm === 'monthly') return `every month on the ${date}` + at
  const on = weekdays.filter((day) => days.includes(day))
  if (!on.length) return ''
  return `every ${[on.slice(0, -1).join(', '), on.at(-1)].filter(Boolean).join(' and ')}` + at
}
