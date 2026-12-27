// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { renderQuestion } from './messageMarkdown'

it('draws the marks that the message field shows', () => {
  const page = document.createElement('div')
  const markdown = '**bold** *italic* ~~gone~~ <u>under</u> `a == b` ==marked **words**=='
  page.append(renderQuestion({ markdown, files: [] }, { path: 'Note.md', entries: [], onPassage: vi.fn() })!)
  expect(page.querySelector('p')!.innerHTML).toBe(
    '<strong>bold</strong> <em>italic</em> <del>gone</del> <u>under</u> <code>a == b</code> ' +
      '<mark>marked <strong>words</strong></mark>',
  )
})
