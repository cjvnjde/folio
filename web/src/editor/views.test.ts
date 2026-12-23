import { describe, expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import { readSettings } from './viewSettings'
import { columnsOf, foldersOf, OtherNotes, selectRows, summarize, valuesOf } from './views'

it('matches individual items only in list properties', () => {
  const note: Entry = { kind: 'note', path: 'Tea, coffee.md', id: 'one', revision: 1, hash: '', size: 1 }
  const notes = new Map([[note, summarize('---\nlabel: Tea, coffee\ntags: [Tea, coffee]\n---\n', false)]])
  for (const key of ['label', 'note', 'tags']) {
    expect(selectRows(readSettings('filters: {' + key + ': Tea}'), notes)).toHaveLength(
      key === 'tags' ? 1 : 0,
    )
  }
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
    expect(columnsOf(notes, false)).toEqual(['note', ...own, 'folder', 'path'])
    expect(columnsOf(notes, true)).toEqual(['task', 'done', 'note', ...own, 'folder', 'path'])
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
  })
})
