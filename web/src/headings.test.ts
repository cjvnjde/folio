import { expect, it } from 'vitest'
import { headings } from './headings'

it('leaves the YAML header out and keeps file offsets', () => {
  const text = '---\r\nstatus: open\r\ntags: [a]\r\n---\r\n# One 😀\r\n\r\ntext\r\n\r\n## Two\r\n'
  const found = headings(text)
  expect(found.map((h) => h.title)).toEqual(['One 😀', 'Two'])
  expect(found.map((h) => h.from)).toEqual([text.indexOf('# One'), text.indexOf('## Two')])
})

it('reads a note that starts with a rule', () => {
  expect(headings('---\n\nTitle\n===\n').map((h) => h.title)).toEqual(['Title'])
  expect(headings('---\n\n# One\n\n---\n\n# Two\n').map((h) => h.title)).toEqual(['One', 'Two'])
  expect(headings('# Only').map((h) => h.from)).toEqual([0])
})
