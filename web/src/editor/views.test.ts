import { expect, it } from 'vitest'
import type { Entry } from '../api'
import { definition, selectRows, summarize } from './views'

it('matches individual items only in list properties', () => {
  const note: Entry = { kind: 'note', path: 'Tea, coffee.md', id: 'one', revision: 1, hash: '', size: 1 }
  const notes = new Map([[note, summarize('---\nlabel: Tea, coffee\ntags: [Tea, coffee]\n---\n', false)]])
  for (const key of ['label', 'note', 'tags']) {
    expect(selectRows(definition('filters: {' + key + ': Tea}'), notes)).toHaveLength(key === 'tags' ? 1 : 0)
  }
})

it('matches numbers by their value', () => {
  const note: Entry = { kind: 'note', path: 'Tea.md', id: 'one', revision: 1, hash: '', size: 1 }
  const notes = new Map([[note, summarize('---\nrating: 4.50\nempty:\n---\n', false)]])
  expect(selectRows(definition('filters: {rating: 4.5}'), notes)).toHaveLength(1)
  expect(selectRows(definition('filters: {rating: 4}'), notes)).toHaveLength(0)
  expect(selectRows(definition('filters: {empty: 0}'), notes)).toHaveLength(0)
})

it('filters and sorts dynamic views, ignoring code examples and YAML tasks', () => {
  const cfg = definition('source: tasks\nlayout: list\nfilters: {done: false, tags: work}\nsort: -order')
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
  expect(() => definition('source: invalid')).toThrow()
  expect(() => definition('columns: [x]\nfilters: test')).toThrow()
})
