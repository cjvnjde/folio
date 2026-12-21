import { expect, it } from 'vitest'
import { excerpt, properties, propertyPatches, type Field } from './properties'
import { BufferText, Snapshots } from './editor/buffer'
import { definition, selectRows, summarize } from './editor/views'
import type { Entry } from './types'

function apply(text: string, fields: Field[]) {
  return new Snapshots().prepare(text, propertyPatches(text, fields), new BufferText(text))?.source.text
}

it('updates only edited spans and preserves unfamiliar YAML and literal Markdown', () => {
  const input =
    '\uFEFF---\r\nstatus: open  # important\r\ntags:\r\n  - demo\r\n  - test\r\nextra:\r\n  nesting: {a: 1}\r\n---\nHello 😀  \r'
  const { fields, keys } = properties(input)
  expect(keys.size).toBe(3)
  expect(fields.map((f) => f.value)).toEqual(['open', 'demo, test'])
  expect(propertyPatches(input, fields)).toEqual([])
  expect(apply(input, [{ ...fields[0], value: 'in progress' }, fields[1]])).toBe(
    input.replace('open', '"in progress"'),
  )
  expect(apply(input, [fields[0], { ...fields[1], value: 'one, two' }])).toBe(
    input.replace('tags:\r\n  - demo\r\n  - test', 'tags: ["one","two"]'),
  )
  expect(apply(input, [fields[1]])).toBe(input.replace('status: open  # important\r\n', ''))
  expect(() => apply(input, [{ name: 'extra', type: 'Text', value: 'no' }])).toThrow()
})

it('adds a portable typed header and removes it without changing the body', () => {
  const body = '\uFEFFhello\r\nMixed\n'
  const fields: Field[] = [
    { name: 'priority', value: '3', type: 'Number' },
    { name: 'ready', value: 'false', type: 'Checkbox' },
    { name: 'Due date', value: '2027-01-02', type: 'Date' },
    { name: 'tags', value: 'list, two', type: 'List' },
    { name: 'link', value: '[[Other]]', type: 'Text' },
  ]
  const result = apply(body, fields)!
  expect(result).toContain('\uFEFF---\r\npriority: 3\r\nready: false\r\n')
  const header = properties(result)
  expect(header.fields.map((f) => f.type)).toEqual(fields.map((f) => f.type))
  expect(header.references[0].from).toBe(result.indexOf('[[Other]]'))
  expect(apply(result, [])).toBe(body)
  expect(() => apply('---\nkey: [\n---\n', fields)).toThrow()
})

it('keeps note previews readable without exposing YAML or Markdown checkbox syntax', () => {
  expect(excerpt('---\r\nstatus: open\r\n---\n## Plan\n\n- [ ] Pack\n- [X] Book\n- Later')).toBe(
    'Plan\n☐ Pack\n☑ Book\n• Later',
  )
})

it('matches individual items only in list properties', () => {
  const note: Entry = { kind: 'note', path: 'Tea, coffee.md', id: 'one', revision: 1, hash: '', size: 1 }
  const notes = new Map([[note, summarize('---\nlabel: Tea, coffee\ntags: [Tea, coffee]\n---\n', false)]])
  for (const key of ['label', 'note', 'tags']) {
    expect(selectRows(definition('filters: {' + key + ': Tea}'), notes)).toHaveLength(key === 'tags' ? 1 : 0)
  }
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

it('renames a property in place and lets another field take the freed name', () => {
  const input = '---\nstatus: open\n"Due date": 2027-01-02\ntags: [a]\n---\nBody\n'
  const stored = properties(input).fields.map((f) => ({ ...f, was: f.name }))
  expect(apply(input, stored.map((f, i) => (i === 0 ? { ...f, name: 'state' } : f)))).toBe(
    input.replace('status:', 'state:'),
  )
  expect(apply(input, stored.map((f, i) => (i === 1 ? { ...f, name: 'due', value: '2027-02-03' } : f)))).toBe(
    input.replace('"Due date": 2027-01-02', 'due: "2027-02-03"'),
  )
  expect(
    apply(input, [{ ...stored[0], name: 'old status' }, stored[1], stored[2], { name: 'status', type: 'Text', value: 'new' }]),
  ).toBe(input.replace('status: open', '"old status": open').replace('tags: [a]\n', 'tags: [a]\nstatus: "new"\n'))
  expect(() => apply(input, [{ ...stored[0], name: 'tags' }, stored[1], stored[2]])).toThrow()
})
