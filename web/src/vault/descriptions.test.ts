import { expect, it } from 'vitest'
import { descriptionOf, purposeOf } from './descriptions'

const purpose = (text: string, path = 'Trips/Project.md') => purposeOf({ kind: 'note', path, text })

it('takes the property description', () => {
  expect(descriptionOf('---\ndescription: "Short: and friendly"\ntags: [mail]\n---\n\nHello.')).toBe(
    'Short: and friendly',
  )
  expect(descriptionOf('---\ndescription: |\n  First try.\n  Only kept.\n---\n')).toBe(
    'First try.\nOnly kept.',
  )
  expect(descriptionOf('---\nstatus: open\n---\n\ndescription: none')).toBe('')
})

it('takes the first sentence of a project note, unless it has a description', () => {
  const text = '# Trips\n\nAll trips by **train**, with [Porto](../Porto.md)\nin June. Two places at most.\n'
  expect(purpose(text)).toBe('All trips by train, with Porto in June.')
  expect(purpose(`---\ndescription: Where we go\n---\n${text}`)).toBe('Where we go')
  expect(purpose(`---\nstatus: open\n---\n${text}`)).toBe('All trips by train, with Porto in June.')
  // What a note starts with is mostly not about the note.
  expect(purpose(text, 'Trips/Porto.md')).toBe('')
})

it('says nothing when a project note has no sentence', () => {
  for (const text of ['', '# Trips\n', '- Porto\n- Lisbon\n', '![](map.png)\n'])
    expect(purpose(text), text).toBe('')
  expect(purpose('![](map.png)\n\nBy train')).toBe('By train')
})
