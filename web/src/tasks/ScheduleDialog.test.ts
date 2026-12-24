import { expect, it } from 'vitest'
import { writeProperties } from './ScheduleDialog'

const write = (text: string, given: Partial<Parameters<typeof writeProperties>[1]> = {}) =>
  writeProperties(text, { schedule: 'every day at 8:00', writes: 'Today.md', servers: [], ...given })
    .sort((a, b) => b.from - a.from)
    .reduce(
      (result, { from, to, replacement }) => result.slice(0, from) + replacement + result.slice(to),
      text,
    )

it('puts the schedule beside the other properties', () => {
  const text = write('---\ndescription: Open tasks\n---\nList them.')
  expect(text).toMatch(/^---\ndescription: Open tasks\n/)
  expect(text).toMatch(/schedule: "?every day at 8:00"?\nwrites: "?Today.md"?\n---\nList them\.$/)
  expect(text).not.toContain('servers')
})

it('changes only what is different, and takes servers out that were unticked', () => {
  const before = write('List them.', { servers: ['Tracker'] })
  expect(before).toContain('servers: ["Tracker"]')
  expect(write(before, { servers: ['Tracker'] })).toBe(before)
  const after = write(before, { schedule: 'every hour' })
  expect(after).not.toContain('servers')
  expect(after).toMatch(/schedule: "?every hour"?\n/)
  expect(after).toMatch(/List them\.$/)
})
