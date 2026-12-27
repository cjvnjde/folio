import { describe, expect, it } from 'vitest'
import { Outdated, storedValue, withoutProperty, withProperty, withTask, type Task } from './noteChanges'

const note = [
  '\uFEFF---',
  "status:   'Active'   # as of today",
  'due: 2027-01-08',
  'place: {city: Oslo}',
  '',
  'rating: 4.50',
  'tags:',
  '  - tea',
  '  - green',
  'done: false',
  '---',
  '',
  '- [ ] Buy *milk*  ',
  '- [X] Pay',
  '[] Call',
  '',
].join('\r\n')

describe('changing a property of another note', () => {
  const change = (name: string, seen: string, type: Parameters<typeof withProperty>[3]['type'], to: string) =>
    withProperty(note, name, seen, { type, value: to })

  it('writes the value and leaves every other byte alone', () => {
    expect(change('status', 'Active', 'Text', 'On hold')).toBe(note.replace("'Active'", 'On hold'))
    expect(change('status', 'Active', 'Text', '5')).toBe(note.replace("'Active'", '"5"'))
    expect(change('status', 'Active', 'Text', 'Next: #1')).toBe(note.replace("'Active'", '"Next: #1"'))
    expect(change('due', '2027-01-08', 'Date', '2027-02-01')).toBe(note.replace('2027-01-08', '2027-02-01'))
    expect(change('rating', '4.50', 'Number', '5')).toBe(note.replace('4.50', '5'))
    expect(change('done', 'false', 'Checkbox', 'true')).toBe(note.replace('done: false', 'done: true'))
    expect(change('tags', 'tea, green', 'List', 'tea, black')).toBe(
      note.replace('tags:\r\n  - tea\r\n  - green', 'tags: [tea, black]'),
    )
    expect(change('status', 'Active', 'Text', 'Active')).toBe(note)
  })

  it('empties a value and keeps its line', () => {
    expect(change('due', '2027-01-08', 'Date', '')).toBe(note.replace('2027-01-08', '""'))
    expect(change('rating', '4.50', 'Number', '')).toBe(note.replace('4.50', '""'))
    expect(change('tags', 'tea, green', 'List', '')).toContain('\r\ntags: []\r\ndone')
    expect(change('owner', '', 'Text', '')).toBe(note)
  })

  it('adds a property, and a header to a note without one', () => {
    expect(change('owner', '', 'Text', 'Sam')).toBe(
      note.replace('done: false\r\n', 'done: false\r\nowner: Sam\r\n'),
    )
    expect(withProperty('Text\n', 'status', '', { type: 'Text', value: 'Done' })).toBe(
      '---\nstatus: Done\n---\nText\n',
    )
  })

  it('takes a property out with its line, and leaves every other byte alone', () => {
    expect(withoutProperty(note, 'due', '2027-01-08')).toBe(note.replace('due: 2027-01-08\r\n', ''))
    expect(withoutProperty(note, 'tags', 'tea, green')).toBe(
      note.replace('tags:\r\n  - tea\r\n  - green\r\n', ''),
    )
    expect(withoutProperty('---\nstatus: Done\n---\nText\n', 'status', 'Done')).toBe('Text\n')
    expect(() => withoutProperty(note, 'due', '2027-02-01')).toThrow(Outdated)
  })

  it('leaves the other keys as they are written', () => {
    const odd = '---\n" status ": todo\n"": ""\ndone: false\n---\n'
    const done = { type: 'Checkbox', value: 'true' } as const
    expect(withProperty(odd, 'done', 'false', done)).toBe(odd.replace('false', 'true'))
    expect(withProperty(odd, ' status ', 'todo', { type: 'Text', value: 'next' })).toBe(
      odd.replace('todo', 'next'),
    )
    expect(withProperty(odd, 'owner', '', { type: 'Text', value: 'Sam' })).toBe(
      odd.replace('false\n', 'false\nowner: Sam\n'),
    )
  })

  it('changes nothing if the value is another one now', () => {
    expect(() => change('status', 'Done', 'Text', 'On hold')).toThrow(Outdated)
    expect(() => change('owner', 'Sam', 'Text', 'Kim')).toThrow(Outdated)
    expect(() => change('status', '', 'Text', 'Kim')).toThrow(Outdated)
  })

  it('leaves values alone that it can not write', () => {
    expect(() => change('place', '', 'Text', 'Bergen')).toThrow('already exists in Source mode')
    expect(() => change('rating', '4.50', 'Number', 'high')).toThrow('Enter a number')
    expect(() => withProperty('---\na: [\n---\n', 'a', '', { type: 'Text', value: 'b' })).toThrow(
      'Source mode',
    )
  })

  it('reads the value as it is written', () => {
    expect(storedValue(note, 'rating')).toMatchObject({ type: 'Number', value: '4.50' })
    expect(storedValue(note, 'owner')).toBeUndefined()
  })
})

describe('ticking a task of another note', () => {
  const task = (mark: string, label: string, done = false): Task => ({ at: note.indexOf(mark), label, done })

  it('changes the one character of the checkbox', () => {
    expect(withTask(note, task('[ ]', 'Buy *milk*'), true)).toBe(note.replace('[ ]', '[x]'))
    expect(withTask(note, task('[X]', 'Pay', true), false)).toBe(note.replace('[X]', '[ ]'))
    expect(withTask(note, task('[]', 'Call'), true)).toBe(note.replace('[]', '[x]'))
    expect(withTask(note, task('[ ]', 'Buy *milk*'), false)).toBe(note)
  })

  it('changes nothing if the task is not there any more', () => {
    const buy = task('[ ]', 'Buy *milk*')
    for (const changed of [
      note.replace('milk', 'bread'),
      note.replace('[ ]', '[x]'),
      note.replace('due', 'date'),
      '',
    ])
      expect(() => withTask(changed, buy, true)).toThrow(Outdated)
  })
})
