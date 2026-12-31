import { expect, it } from 'vitest'
import dates from './templates.dates.json'
import titles from './templates.titles.json'
import {
  fillTemplate,
  headerChanges,
  isTemplate,
  newNote,
  relocate,
  templateFolder,
  templates,
} from './templates'
import { pageTitle } from './titles'
import type { Document, Entry } from '../api'

const now = new Date(2026, 11, 22, 9, 5)
const fill = (text: string, title = '') => fillTemplate(text, { title, now })

const entry = (path: string, more: Partial<Entry> = {}) =>
  ({ id: path, path, kind: path.endsWith('.md') ? 'note' : 'folder', deleted: false, ...more }) as Entry

it('fills in the date, the time and the title, and keeps the blanks', () => {
  expect(fill('{{date}} {{ time }} {{Title}} {{Where to?}}', 'Porto').body).toBe(
    '2026-12-22 09:05 Porto {{Where to?}}',
  )
  expect(fill('{{date:dddd, D MMMM YYYY}} {{time: H.mm}} {{date:[Week] W, Do}}').body).toBe(
    'Tuesday, 22 December 2026 9.05 Week 52, 22nd',
  )
  // A page without a title leaves a blank for it.
  expect(fill('# {{title}}').body).toBe('# {{title}}')
  expect([pageTitle('Untitled'), pageTitle('Untitled (3)'), pageTitle(' Untitled ideas ')]).toEqual([
    '',
    '',
    'Untitled ideas',
  ])
})

it('writes dates like the server does for the assistant', () => {
  for (const [time, formats] of Object.entries(dates))
    for (const [format, expected] of Object.entries(formats)) {
      // These depend on the time zone.
      if (/^[XZ]/.test(format)) continue
      expect(fillTemplate(`{{date:${format}}}`, { title: '', now: new Date(time) }).body).toBe(expected)
    }
  expect(fill('{{time:z}}').body).toMatch(/^[A-Z]/)
})

it('keeps the folder with the template, and writes valid properties', () => {
  expect(fill('---\nfolder: Trips\ntags: [trip]\n---\n\nText')).toEqual({
    header: '---\ntags: [trip]\n---',
    body: '\n\nText',
  })
  expect(fill('---\nfolder: Trips\n---\n\nText')).toEqual({ header: '', body: 'Text' })
  expect(
    fill(
      '---\nname: {{title}}\nquote: "{{title}}!"\nsummary: "Notes on {{title}}"\nsingle: \'Notes on {{title}}\'\nday: {{date}}\ndue: {{When?}}\nby: "{{Who?}}"\ntags: [a, {{b}}]\n---\n',
      'A: "b" \'c\'',
    ).header,
  ).toBe(
    '---\nname: "A: \\"b\\" \'c\'"\nquote: "A: \\"b\\" \'c\'!"\nsummary: "Notes on A: \\"b\\" \'c\'"\nsingle: \'Notes on A: "b" \'\'c\'\'\'\nday: 2026-12-22\ndue:\nby:\ntags: [a,]\n---',
  )
  expect(fill('---\r\nfolder: Trips\r\nx: 1\r\n---\r\n\r\nText\r\n')).toEqual({
    header: '---\r\nx: 1\r\n---',
    body: '\r\n\r\nText\r\n',
  })
})

// The server fills in the same ones for the assistant.
it.each(titles)('keeps all properties whatever the title is: $name', ({ template, title, want }) => {
  expect(fill(`---\n${template}\n---\nText`, title)).toEqual({
    header: `---\n${want}\n---`,
    body: '\nText',
  })
})

const merged = (text: string, header: string) =>
  headerChanges(text, header).reduceRight(
    (s, { from, to, insert }) => s.slice(0, from) + insert + s.slice(to),
    text,
  )

it('adds properties without changing the ones a note has', () => {
  const header = '---\nstatus: draft\ntags: [trip, Family]\nday: 2026-12-22\n---'
  expect(merged('Text', header)).toBe(header + '\n\nText')
  expect(merged('', header)).toBe(header + '\n')
  const text = merged('---\n# Mine\nstatus: done\ntags: [family, x]\nday:\nmap: {a: 1}\n---\nText', header)
  expect(text).toBe(
    '---\n# Mine\nstatus: done\ntags: ["family","x","trip"]\nday: "2026-12-22"\nmap: {a: 1}\n---\nText',
  )
  expect(merged('---\na: [\n---\nText', header)).toBe('---\na: [\n---\nText')
})

it('keeps relative links working in another folder', () => {
  const text =
    '[a](../Trips/A%20b.md#x) ![p](p.png) <img src="p.png" width="3"> [w](https://x.y) [h](#h) [[A b]] [b]({{Link}})\n\n[r]: <A.md>'
  expect(relocate(text, 'Templates/T.md', 'Work/2026/N.md')).toBe(
    '[a](../../Trips/A%20b.md#x) ![p](../../Templates/p.png) <img src="../../Templates/p.png" width="3"> [w](https://x.y) [h](#h) [[A b]] [b]({{Link}})\n\n[r]: <../../Templates/A.md>',
  )
  expect(relocate(text, 'Work/T.md', 'Work/N.md')).toBe(text)
})

it('lists the notes in the templates folder by name', () => {
  const entries = [
    entry('Templates/Trip 10.md'),
    entry('Templates/Work/Trip 9.md'),
    entry('Templates/Gone.md', { deleted: true }),
    entry('Notes/Templates/No.md'),
    entry('templates'),
  ]
  expect(templates(entries).map((one) => one.path)).toEqual([
    'Templates/Work/Trip 9.md',
    'Templates/Trip 10.md',
  ])
  expect(templateFolder(entries)).toBe('templates')
  expect(templateFolder([entry('Work/Templates')])).toBe('Templates')
  expect(isTemplate('Templates.md')).toBe(false)
})

it('starts a new note from the template of the closest folder', async () => {
  const texts: Record<string, string> = {
    'Templates/All.md': '---\nfolder: /\n---\nAll {{title}}',
    'Templates/Trip.md': '---\nfolder: /Trips/\nname: {{title}} notes\n---\nTrip',
    'Templates/Two.md': '---\nfolder: [Trips/2026, Work]\n---\nTwo ![](p.png)',
    'Templates/None.md': '---\nfolder:\n---\nNone',
    'Templates/Away.md': '',
  }
  const read = async (id: string) => {
    if (id === 'Templates/Away.md') throw new Error('Not downloaded')
    return { text: texts[id] } as Document
  }
  const entries = Object.keys(texts).map((path) => entry(path))
  const start = (path: string, title = '') => newNote(path, title, entries, read)
  expect(await start('A.md', 'A')).toBe('All A')
  expect(await start('Trips/A.md', 'A')).toBe('---\nname: A notes\n---\nTrip')
  expect(await start('trips/2025/A.md')).toBe('---\nname: notes\n---\nTrip')
  expect(await start('Trips/2026/May/A.md')).toBe('Two ![](../../../Templates/p.png)')
  expect(await start('Tripsy/A.md', 'A')).toBe('All A')
  expect(await start('Templates/A.md')).toBe('')
  expect(await start('Skills/A.md')).toBe('')
  expect(await start('Automations/A.md')).toBe('')
  expect(await start('Trips/🧳 Project.md')).toBe('')
  expect(await newNote('A.md', '', entries.slice(1), read)).toBe('')

  // Two templates for one folder: the first by name, not the first to load.
  const slow = async (id: string) => {
    await new Promise((resolve) => setTimeout(resolve, id.includes('First') ? 5 : 0))
    return { text: '---\nfolder: Trips\n---\n' + id }
  }
  const pair = [entry('Templates/Second.md'), entry('Templates/First.md')]
  expect(await newNote('Trips/A.md', '', pair, slow)).toBe('Templates/First.md')
})

it('finds the template of a folder in another form of its accents', async () => {
  const [one, two] = ['\u00dcbungen', 'U\u0308bungen']
  for (const [folder, typed] of [
    [one, two],
    [two, one],
  ]) {
    const read = async () => ({ text: `---\nfolder: ${typed}\n---\nOwn` }) as Document
    const start = (path: string) => newNote(path, '', [entry('Templates/Own.md')], read)
    expect(await start(folder + '/Mai/A.md')).toBe('Own')
    expect(await start(folder + '2/A.md')).toBe('')
  }
})
