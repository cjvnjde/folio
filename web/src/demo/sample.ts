import dayjs from 'dayjs'
import { files, history, notes, recent } from 'virtual:sample-vault'
import type { Operation } from '../api'
import chart from '../editor/charts/chart.md?raw'
import { sampleId, type SampleFile } from './server'
import welcome from './Welcome.md?raw'

/** The note that the demo opens with. */
export const firstNote = 'Welcome.md'

// Skills and automations are for the assistant.
const usable = (path: string) => !path.startsWith('Skills/') && !path.startsWith('Automations/')

// The sample trips are around this month. Here they are around the one of the visit, so
// that the calendar has something to show.
const written = dayjs('2027-07-01')
function moveDates(text: string) {
  const months = dayjs().startOf('month').diff(written, 'month')
  return text.replace(/^when: ([\d-]{10})/m, (_, day: string) => {
    return `when: ${dayjs(day).add(months, 'month').format('YYYY-MM-DD')}`
  })
}

/** The files of the vault, edited in the hours before the visit. */
export function sampleFiles(): SampleFile[] {
  const texts = new Map([[firstNote, welcome.replace('CHART', () => chart.trim())]])
  for (const path of [...recent, ...Object.keys(notes)])
    if (usable(path)) texts.set(path, moveDates(notes[path]))
  const hoursAgo = (hours: number) => dayjs().subtract(hours, 'hour').toISOString()
  return [
    ...[...texts].map(([path, text], i) => ({ path, text, editedAt: hoursAgo(i + 1) })),
    ...files.map((file) => ({ ...file, editedAt: hoursAgo(texts.size + 1) })),
  ]
}

/** What happened to one note in the days before the visit, for its history. */
export async function sampleChanges(): Promise<Operation[]> {
  const entityId = await sampleId(history[0].path!)
  return history.map(({ at: [days, hour, minute], ...change }, i) => ({
    ...change,
    entityId,
    opId: `sample-${i}`,
    deviceId: '',
    deviceSequence: i,
    baseRevision: i,
    editedAt: dayjs().subtract(days, 'day').hour(hour).minute(minute).toISOString(),
  }))
}
