// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { contextFiles } from './context'
import { labelNames, linkMentions, renderQuestion } from './messageMarkdown'
import { file } from '../testing'

it('draws the marks that the message field shows', () => {
  const page = document.createElement('div')
  const markdown = '**bold** *italic* ~~gone~~ <u>under</u> `a == b` ==marked **words**=='
  page.append(renderQuestion({ markdown, files: [] }, { path: 'Note.md', entries: [] })!)
  expect(page.querySelector('p')!.innerHTML).toBe(
    '<strong>bold</strong> <em>italic</em> <del>gone</del> <u>under</u> <code>a == b</code> ' +
      '<mark>marked <strong>words</strong></mark>',
  )
})

it('makes labels of other chats, whatever is in their names', () => {
  const page = document.createElement('div')
  const text = 'As in @[Read \\@Plan.md \\*now\\*](/chat/a-1) and `@[x](/chat/b)`, but @Plan.md'
  const files = contextFiles([file('Plan.md')], 'page')
  const linked = linkMentions(text, undefined, files)
  expect(linked.files.map(({ path }) => path)).toEqual(['Plan.md'])
  page.append(renderQuestion(linked, { path: 'Note.md', entries: [] })!)
  const [chat, note, ...others] = page.querySelectorAll('a')
  expect([chat.className, chat.textContent, chat.getAttribute('href'), chat.target]).toEqual([
    'ai-mention',
    '@Read @Plan.md *now*',
    '/chat/a-1',
    '',
  ])
  expect(note.textContent).toBe('@Plan.md')
  expect(others).toEqual([])
  expect(page.querySelector('code')!.textContent).toBe('@[x](/chat/b)')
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

it('makes a label of a folder, which opens nothing', () => {
  const page = document.createElement('div')
  const index = contextFiles([file('Trips/Oslo', { kind: 'folder' })], 'page')
  page.append(
    renderQuestion(linkMentions('Save it in @Trips/Oslo/ **now**', undefined, index), {
      path: 'Note.md',
      entries: [],
    })!,
  )
  const answer = document.createElement('p')
  answer.textContent = 'It is in @Trips/Oslo/.'
  labelNames(answer, index)
  for (const shown of [page, answer]) {
    const label = shown.querySelector<HTMLElement>('.ai-server')!
    expect([label.textContent, label.dataset.preview]).toEqual(['@Oslo', 'Trips/Oslo'])
    expect(shown.querySelector('a')).toBeNull()
  }
  expect(answer.textContent).toBe('It is in @Oslo.')
})
