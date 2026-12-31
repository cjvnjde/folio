import { describe, expect, it, vi } from 'vitest'
import type { Entry } from '../../api'
import { dateLabel } from '../../vault/dates'
import { readSettings } from './viewSettings'
import {
  columnsOf,
  filtersOf,
  foldersOf,
  groupLabel,
  groupRows,
  OtherNotes,
  selectRows,
  summarize,
  typeOf,
  valueLabel,
  valuesOf,
  withRow,
} from './views'

it('matches individual items only in list properties', () => {
  const note: Entry = { kind: 'note', path: 'Tea, coffee.md', id: 'one', revision: 1, hash: '', size: 1 }
  const notes = new Map([[note, summarize('---\nlabel: Tea, coffee\ntags: [Tea, coffee]\n---\n', false)]])
  for (const key of ['label', 'note', 'tags']) {
    expect(selectRows(readSettings('filters: {' + key + ': Tea}'), notes)).toHaveLength(
      key === 'tags' ? 1 : 0,
    )
  }
})

it('leaves out a text with several lines', () => {
  const { fields } = summarize('---\ninstructions: |\n  One\n  Two\nstatus: open\n---\n', false)
  expect([...fields.keys()]).toEqual(['status'])
})

it('matches numbers by their value', () => {
  const note: Entry = { kind: 'note', path: 'Tea.md', id: 'one', revision: 1, hash: '', size: 1 }
  const notes = new Map([[note, summarize('---\nrating: 4.50\nempty:\n---\n', false)]])
  expect(selectRows(readSettings('filters: {rating: 4.5}'), notes)).toHaveLength(1)
  expect(selectRows(readSettings('filters: {rating: 4}'), notes)).toHaveLength(0)
  expect(selectRows(readSettings('filters: {empty: 0}'), notes)).toHaveLength(0)
})

it('filters and sorts dynamic views, ignoring code examples and YAML tasks', () => {
  const cfg = readSettings('source: tasks\nlayout: list\nfilters: {done: false, tags: work}\nsort: -order')
  const notes = new Map<Entry, ReturnType<typeof summarize>>()
  for (const order of [2, 10]) {
    const note = {
      kind: 'note' as const,
      path: order + '.md',
      id: String(order),
      revision: 1,
      hash: '',
      size: 1,
    }
    notes.set(
      note,
      summarize(
        '---\norder: ' +
          order +
          '\ntags: [work, demo]\n---\n- [ ] Buy milk\n- [x] Done\n~~~md\n- [ ] Example\n~~~',
        true,
      ),
    )
  }
  const rows = selectRows(cfg, notes)
  expect(rows.map((row) => row.entry.id)).toEqual(['10', '2'])
  expect(rows[0].data.get('task')).toBe('Buy milk')
  expect(() => readSettings('source: invalid')).toThrow()
  expect(() => readSettings('columns: [x]\nfilters: test')).toThrow()
})

describe('what the notes have to choose from', () => {
  const entry = (path: string, more: Partial<Entry> = {}): Entry => ({
    kind: 'note',
    path,
    id: path,
    revision: 1,
    hash: path,
    size: 1,
    ...more,
  })
  const texts = new Map([
    [entry('A/One.md'), '---\nstatus: Active\nversion: 1.10\ntags: [tea, green]\n---\n- [ ] Buy\n- [x] Pay'],
    [entry('Two.md'), '---\nrating: 4\nstatus: Active\ntags: [tea]\npublished: true\n---\n'],
  ])
  const notes = new Map([...texts].map(([note, text]) => [note, summarize(text, true)]))

  it('offers the properties as columns', () => {
    const own = ['published', 'rating', 'status', 'tags', 'version']
    expect(columnsOf(notes, false)).toEqual(['note', ...own, 'edited', 'folder', 'path'])
    expect(columnsOf(notes, true)).toEqual(['task', 'done', 'note', ...own, 'edited', 'folder', 'path'])
    expect(filtersOf(notes, true)).toEqual(['done', 'note', ...own])
  })

  it('offers the values that they have, with their type', () => {
    expect(valuesOf(notes, 'status', false)).toEqual([{ value: 'Active', count: 2 }])
    expect(valuesOf(notes, 'tags', false)).toEqual([
      { value: 'green', count: 1 },
      { value: 'tea', count: 2 },
    ])
    expect(valuesOf(notes, 'rating', false)).toEqual([{ value: 4, count: 1 }])
    expect(valuesOf(notes, 'published', false)).toEqual([{ value: true, count: 1 }])
    expect(valuesOf(notes, 'version', false)).toEqual([{ value: '1.10', count: 1 }])
    expect(valuesOf(notes, 'done', true)).toEqual([
      { value: false, count: 1 },
      { value: true, count: 1 },
    ])
  })

  it('finds a note by each value that it offers', () => {
    for (const name of columnsOf(notes, true))
      for (const { value, count } of valuesOf(notes, name, true)) {
        const config = { tasks: true, filters: new Map([[name, value]]), sort: 'note' }
        expect(selectRows(config, notes)).toHaveLength(count)
      }
  })

  it('counts tags in the text and those nested in them', () => {
    const hikes = new Map([
      [entry('Alps.md'), summarize('Over the ridge #trip/hiking\n\n`#code`', false)],
      [entry('Rome.md'), summarize('---\ntags: [Trip, "#city", old town]\n---\nIn May #trip #food', false)],
      [entry('Soup.md'), summarize('Boil it #food', false)],
    ])
    const shown = (tag: string) =>
      selectRows({ tasks: false, filters: new Map([['tags', tag]]), sort: 'note' }, hikes).map(({ data }) =>
        data.get('tags'),
      )
    expect(shown('trip')).toEqual(['trip/hiking', 'Trip, city, old town, food'])
    expect(shown('trip/hiking')).toEqual(['trip/hiking'])
    expect(shown('#Food')).toHaveLength(2)
    expect(shown('tri')).toEqual([])
    expect(valuesOf(hikes, 'tags', false)).toEqual([
      { value: 'city', count: 1 },
      { value: 'food', count: 2 },
      { value: 'old town', count: 1 },
      { value: 'Trip', count: 2 },
      { value: 'trip/hiking', count: 1 },
    ])
  })

  it('sorts by the last edit, unless a note has a property with that name', () => {
    const edited = new Map([
      [entry('Old.md', { editedAt: '2026-01-02T12:00:00+02:00' }), summarize('', false)],
      [entry('New.md', { editedAt: '2026-03-01T12:00:00Z' }), summarize('', false)],
      [
        entry('Own.md', { editedAt: '2026-05-01T12:00:00Z' }),
        summarize('---\nedited: 2026-02-01\n---', false),
      ],
    ])
    const rows = selectRows({ tasks: false, filters: new Map(), sort: '-edited' }, edited)
    expect(rows.map(({ data }) => valueLabel('edited', data.get('edited')!, false))).toEqual(
      ['2026-03-01', '2026-02-01', '2026-01-02'].map(dateLabel),
    )
    expect(valuesOf(edited, 'edited', false)).toEqual([{ value: '2026-02-01', count: 1 }])
  })

  it('puts numbers in the order of their size, and versions in that of names', () => {
    const order = (values: string[], yaml = 'sort: value') => {
      const all = new Map(values.map((v) => [entry(`${v}.md`), summarize(`---\nvalue: ${v}\n---`, false)]))
      const settings = readSettings(yaml)
      const rows = selectRows(settings, all)
      const groups = groupRows(rows, { ...settings, group: 'value' }).map(({ value }) => value)
      expect(valuesOf(all, 'value', false).map(({ value }) => String(value))).toEqual(
        yaml.includes('-') ? groups.toReversed() : groups,
      )
      return rows.map(({ data }) => data.get('value'))
    }
    expect(order(['4.5', '4.25', '10', '-5', '-10', '0.75'])).toEqual([
      '-10',
      '-5',
      '0.75',
      '4.25',
      '4.5',
      '10',
    ])
    expect(order(['4.5', '4.25', '-5'], 'sort: -value')).toEqual(['4.5', '4.25', '-5'])
    expect(order(['1.10', '1.9', '1.2'])).toEqual(['1.2', '1.9', '1.10'])
    expect(order(['2026', '2025-12-01', '2026-02-01'])).toEqual(['2025-12-01', '2026', '2026-02-01'])

    // One without a number stays first, also where a new row goes.
    const some = new Map([
      [entry('A.md'), summarize('---\nvalue: -1.5\nstate: new\n---', false)],
      [entry('B.md'), summarize('---\nvalue: -1.25\nstate: old\n---', false)],
      [entry('C.md'), summarize('---\nstate: new\n---', false)],
    ])
    const settings = readSettings('sort: value\ngroup: state')
    const rows = selectRows(settings, some)
    expect(rows.map(({ entry }) => entry.path)).toEqual(['C.md', 'A.md', 'B.md'])
    const [group] = groupRows(rows, settings)
    expect(withRow(group, rows[2], rows, settings).map(({ entry }) => entry.path)).toEqual([
      'C.md',
      'A.md',
      'B.md',
    ])
  })

  it('leaves out templates, skills and automations, unless the view is about their folder', async () => {
    const entries = [
      'A.md',
      'Templates/Trip.md',
      'Skills/Work/Week.md',
      'Automations/Daily.md',
      'Trips/Skills/B.md',
    ].map((path) => entry(path))
    const props = { doc: { id: 'open' }, entries, read: async () => ({ text: '' }) }
    const read = async (folder: string) => {
      const found = await new OtherNotes().read(
        props as never,
        { folder, tasks: false },
        new AbortController().signal,
      )
      return [...found.notes.keys()].map(({ path }) => path)
    }
    expect(await read('')).toEqual(['A.md', 'Trips/Skills/B.md'])
    expect(await read('Templates')).toEqual(['Templates/Trip.md'])
    expect(await read('Skills/Work')).toEqual(['Skills/Work/Week.md'])
    expect(await read('Automations')).toEqual(['Automations/Daily.md'])
  })

  it('finds its folder and its tags in another form of their accents', async () => {
    const [one, two] = ['\u00dcbung', 'U\u0308bung']
    const entries = [entry(two, { kind: 'folder' }), entry(two + '/A.md'), entry('B.md')]
    const props = { doc: { id: 'open' }, entries, read: async () => ({ text: '' }) }
    const { signal } = new AbortController()
    const { notes: inside } = await new OtherNotes().read(
      props as never,
      { folder: one, tasks: false },
      signal,
    )
    expect([...inside.keys()].map(({ path }) => path)).toEqual([two + '/A.md'])

    const texts = [`#${two}`, `---\ntags: [${one}, ${two}]\n---\n#${two}`]
    const tagged = new Map(texts.map((text, i) => [entry(`${i}.md`), summarize(text, false)]))
    expect(valuesOf(tagged, 'tags', false)).toEqual([{ value: two, count: 2 }])
    for (const tag of [one, two]) {
      const settings = readSettings(`group: tags\norder: [${tag}]\nfilters: {tags: ${tag}}`)
      const groups = groupRows(selectRows(settings, tagged), settings)
      expect(groups.map(({ value, rows }) => [value, rows.length])).toEqual([[tag, 2]])
    }
  })

  it('puts the rows into groups', () => {
    const groups = (yaml: string) => {
      const settings = readSettings(yaml)
      return groupRows(selectRows(settings, notes), settings).map(({ value, rows }) => [value, rows.length])
    }
    expect(groups('group: status')).toEqual([['Active', 2]])
    expect(groups('group: rating')).toEqual([
      ['4', 1],
      ['', 1],
    ])
    // Two notes with a tag in common are both in its group.
    expect(groups('group: tags')).toEqual([
      ['green', 1],
      ['tea', 2],
    ])
    expect(groups('group: tags\nsort: -tags\norder: [Oolong]')).toEqual([
      ['Oolong', 0],
      ['tea', 2],
      ['green', 1],
    ])
    expect(groups('group: tags\norder: [Tea]\nhidden: [GREEN]')).toEqual([['Tea', 2]])
    expect(groups('group: rating\norder: [~, 4]')).toEqual([
      ['', 1],
      ['4', 1],
    ])
    expect(groups('source: tasks\ngroup: done')).toEqual([
      ['false', 1],
      ['true', 1],
    ])
    expect(groupLabel('done', 'false', true)).toBe('Open')
    expect(groupLabel('status', '', false)).toBe('No status')
  })

  it('has the place of a row that comes into a group', () => {
    const file = (path: string, text: string) =>
      [
        { kind: 'note', path, id: path, revision: 1, hash: path, size: 1 } as Entry,
        summarize(text, true),
      ] as const
    const notes = new Map([
      file('A.md', '---\nstatus: idea\nwhen: 2027-03-01\n---\n- [ ] One\n- [ ] Two\n- [x] Three'),
      file('B.md', '---\nstatus: booked\nwhen: 2027-02-01\n---\n'),
      file('C.md', '---\nstatus: booked\nwhen: 2027-04-01\n---\n'),
    ])
    const order = (source: string, moved: string, to: string) => {
      const settings = readSettings(source)
      const all = selectRows(settings, notes)
      const name = ({ data }: (typeof all)[0]) => data.get(settings.tasks ? 'task' : 'note')
      const group = groupRows(all, settings).find(({ value }) => value === to)!
      return withRow(
        group,
        all.find((row) => name(row) === moved)!,
        all,
        settings,
      ).map(name)
    }
    expect(order('group: status\nsort: when', 'A', 'booked')).toEqual(['B', 'A', 'C'])
    expect(order('group: status\nsort: -when', 'A', 'booked')).toEqual(['C', 'A', 'B'])
    // It has the value of its new group, and not the old one.
    expect(order('group: status\nsort: -status', 'A', 'booked')).toEqual(['A', 'B', 'C'])
    expect(order('group: status\nsort: when', 'B', 'booked')).toEqual(['B', 'C'])
    // Tasks of one note stay in its order.
    expect(order('source: tasks\ngroup: done\nsort: note', 'One', 'true')).toEqual(['One', 'Three'])
    expect(order('source: tasks\ngroup: done\nsort: note', 'Three', 'false')).toEqual(['One', 'Two', 'Three'])
  })

  it('writes a date for people, but not in the name of a note or folder', () => {
    const label = (name: string) => valueLabel(name, '2026-12-30T09:30', false)
    expect(label('when')).toBe(dateLabel('2026-12-30T09:30'))
    expect(['note', 'folder', 'path'].map(label)).toEqual(Array(3).fill('2026-12-30T09:30'))
    expect(groupLabel('when', '2026-12-30', true)).toBe(dateLabel('2026-12-30'))
  })

  it('groups by the day of the last edit', () => {
    const at = (time: string) => entry(time + '.md', { editedAt: new Date(time).toISOString() })
    const days = new Map(
      ['2026-12-24T09:00', '2026-12-24T18:00', '2026-12-23T12:00'].map((time) => [
        at(time),
        summarize('', false),
      ]),
    )
    const settings = readSettings('group: edited\nsort: -edited')
    expect(groupRows(selectRows(settings, days), settings).map(({ value }) => value)).toEqual([
      '2026-12-24',
      '2026-12-23',
    ])
  })

  it('knows the kind of a property from the notes that have it', () => {
    expect(['rating', 'published', 'tags', 'status', 'due'].map((name) => typeOf(notes, name))).toEqual([
      'Number',
      'Checkbox',
      'List',
      'Text',
      'Text',
    ])
  })

  it('offers the folders with notes, and those around them', () => {
    const entries = [
      entry('A/B/One.md'),
      entry('Two.md'),
      entry('Old/Three.md', { deleted: true }),
      entry('Empty', { kind: 'folder' }),
    ]
    expect(foldersOf(entries)).toEqual(['A', 'A/B'])
  })

  it('reads a note again only after it changed', async () => {
    const others = new OtherNotes()
    const read = vi.fn(async (id: string) => {
      if (id === 'Gone.md') throw new Error('Not on this device')
      return { id, text: '---\nstatus: Active\n---' }
    })
    const all = (entries: Entry[]) => {
      const props = { doc: { id: 'open' }, entries, read } as unknown as Parameters<OtherNotes['read']>[0]
      return others.read(props, { folder: '', tasks: false }, new AbortController().signal)
    }
    const { notes, missing } = await all([entry('A.md'), entry('B.md'), entry('Gone.md'), entry('open')])
    expect([notes.size, missing]).toEqual([2, 1])
    expect(read).toHaveBeenCalledTimes(3)
    await all([entry('A.md'), entry('B.md', { revision: 2 }), entry('Gone.md')])
    expect(read.mock.calls.slice(3)).toEqual([['B.md'], ['Gone.md']])

    // What a view writes shows before it is sent, and in every view of the note.
    const drawn = vi.fn()
    const controller = new AbortController()
    others.watch(drawn, controller.signal)
    others.changed('A.md', '---\nstatus: Done\n---')
    const after = await all([entry('A.md')])
    expect([...after.notes.values()][0].fields.get('status')).toBe('Done')
    expect(drawn).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledTimes(5)
    controller.abort()
    others.changed('A.md')
    await all([entry('A.md')])
    expect(drawn).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledTimes(6)
  })
})
