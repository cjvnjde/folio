import { describe, expect, it } from 'vitest'
import { anchorOffset, headings } from './headings'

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

it('takes no line of an equation for a heading', () => {
  expect(headings('# One\n$$\nE\n=\nmc^2\n$$\n## Two').map((h) => h.title)).toEqual(['One', 'Two'])
})

it('strips inline text color and highlight tags from heading titles and slugs', () => {
  const found = headings(
    '# <span style="color:#c43343">Summary</span>\n\n## ==Important== <mark style="background:#dcebff">Note</mark>\n',
  )
  expect(found.map((h) => [h.title, h.slug])).toEqual([
    ['Summary', 'summary'],
    ['Important Note', 'important-note'],
  ])
})

describe('the part of a note that a link leads to', () => {
  const text = '# First part\n\nSome words ^one\n\n## Second *part*\n\nx^two ^two\n\n## C# basics\n'
  it.each([
    ['#first-part', text.indexOf('# First')],
    ['second-part', text.indexOf('## Second')],
    ['#First Part', text.indexOf('# First')],
    ['#^one', text.indexOf('^one')],
    ['^two', text.lastIndexOf('^two')],
    ['', 0],
    ['#', 0],
    ['#C# basics', text.indexOf('## C#')],
    ['#First part#Second part', 0],
    ['#line=1', 0],
    ['line=3', text.indexOf('Some words')],
    ['#line=99', text.lastIndexOf('\n') + 1],
    ['#line=0', null],
    ['#third', null],
    ['#third#fourth', null],
    ['#^o', null],
  ])('%s', (anchor, offset) => expect(anchorOffset(text, anchor)).toBe(offset))
})
