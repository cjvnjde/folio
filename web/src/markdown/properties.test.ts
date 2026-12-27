import { expect, it } from 'vitest'
import { properties, propertyPatches, type Field } from './properties'

function apply(text: string, fields: Field[]) {
  return propertyPatches(text, fields)
    .toSorted((a, b) => b.from - a.from)
    .reduce((result, { from, to, quote, replacement }) => {
      expect(result.slice(from, to)).toBe(quote)
      return result.slice(0, from) + replacement + result.slice(to)
    }, text)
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
  const result = apply(body, fields)
  expect(result).toContain('\uFEFF---\r\npriority: 3\r\nready: false\r\n')
  const header = properties(result)
  expect(header.fields.map((f) => f.type)).toEqual(fields.map((f) => f.type))
  expect(header.references[0].from).toBe(result.indexOf('[[Other]]'))
  expect(apply(result, [])).toBe(body)
  expect(() => apply('---\nkey: [\n---\n', fields)).toThrow()
})

it('renames a property in place and lets another field take the freed name', () => {
  const input = '---\nstatus: open\n"Due date": 2027-01-02\ntags: [a]\n---\nBody\n'
  const stored = properties(input).fields.map((f) => ({ ...f, was: f.name }))
  expect(
    apply(
      input,
      stored.map((f, i) => (i === 0 ? { ...f, name: 'state' } : f)),
    ),
  ).toBe(input.replace('status:', 'state:'))
  expect(
    apply(
      input,
      stored.map((f, i) => (i === 1 ? { ...f, name: 'due', value: '2027-02-03' } : f)),
    ),
  ).toBe(input.replace('"Due date": 2027-01-02', 'due: "2027-02-03"'))
  expect(
    apply(input, [
      { ...stored[0], name: 'old status' },
      stored[1],
      stored[2],
      { name: 'status', type: 'Text', value: 'new' },
    ]),
  ).toBe(
    input.replace('status: open', '"old status": open').replace('tags: [a]\n', 'tags: [a]\nstatus: "new"\n'),
  )
  expect(() => apply(input, [{ ...stored[0], name: 'tags' }, stored[1], stored[2]])).toThrow()
})

it('keeps names with a colon that are there, but takes no new ones', () => {
  const input = '---\ndc:creator: Anna\n"a:b": 1\nstatus: idea\n---\n'
  const stored = properties(input).fields
  const status = { name: 'status', type: 'Text', value: 'done' } as const
  expect(apply(input, [stored[0], stored[1], status])).toBe(input.replace('idea', '"done"'))
  expect(() => apply(input, [...stored, { ...status, name: 'c:d' }])).toThrow('without a colon')
  expect(() => apply(input, [stored[0], stored[1], { ...status, name: 'c:d', was: 'status' }])).toThrow(
    'without a colon',
  )
})

it('keeps numbers as they are written', () => {
  const input = '---\nversion: 1.10\nid: 12345678901234567890\nlimit: 0x1F\n---\n'
  const { fields } = properties(input)
  expect(fields.map((f) => f.value)).toEqual(['1.10', '12345678901234567890', '31'])
  expect(apply(input, [{ ...fields[0], type: 'Text' }, ...fields.slice(1)])).toBe(
    input.replace('1.10', '"1.10"'),
  )
  expect(apply(input, [{ ...fields[0], value: '2.0' }, ...fields.slice(1)])).toBe(
    input.replace('1.10', '2.0'),
  )
})
