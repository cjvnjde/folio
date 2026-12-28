// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { renderQuestion } from './messageMarkdown'

it('draws the marks that the message field shows', () => {
  const page = document.createElement('div')
  const markdown = '**bold** *italic* ~~gone~~ <u>under</u> `a == b` ==marked **words**=='
  page.append(renderQuestion({ markdown, files: [] }, { path: 'Note.md', entries: [] })!)
  expect(page.querySelector('p')!.innerHTML).toBe(
    '<strong>bold</strong> <em>italic</em> <del>gone</del> <u>under</u> <code>a == b</code> ' +
      '<mark>marked <strong>words</strong></mark>',
  )
})

it('draws a box in front of a task, and no other field', () => {
  const page = document.createElement('div')
  const markdown = '- [ ] one\n- [x] two\n\n<input value="a">'
  page.append(renderQuestion({ markdown, files: [] }, { path: 'Note.md', entries: [] })!)
  const boxes = [...page.querySelectorAll('input')]
  expect(boxes.map((box) => [box.className, box.disabled, box.checked])).toEqual([
    ['folio-task', true, false],
    ['folio-task', true, true],
  ])
  expect([...page.querySelectorAll('li')].map((item) => item.firstElementChild)).toEqual(boxes)
  expect(page.textContent).toContain('<input value="a">')
})
