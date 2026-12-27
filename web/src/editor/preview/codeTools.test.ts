// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { openNote, settled } from '../testing/testNote'

it.each([
  ['a list', '- item\n\n  ```js\n  if (a) {\n    b()\n\n  }\n  ```', 'if (a) {\n  b()\n\n}'],
  ['a callout', '> [!note]\n> ```\n> one\n>\n> > two\n> ```', 'one\n\n> two'],
  ['the note', 'text\n\n```\n  one\r\n\ttwo\n```', '  one\r\n\ttwo'],
  ['a block without its end', '- ```\n  one\n  two', 'one\ntwo'],
  ['an empty block', '```\n```', ''],
])('copies the code in %s without the marks around it', async (_, source, code) => {
  const writeText = vi.fn(async () => {})
  vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }))
  const { view } = await openNote(source)
  await settled()
  view.scrollDOM.querySelector<HTMLElement>('[title="Copy code"]')!.click()
  await settled()
  expect(writeText).toHaveBeenCalledWith(code)
})

it('gives each block of code one toolbar, and none to what is drawn', async () => {
  const onMediaComment = vi.fn()
  const { view } = await openNote('```js\none\n```\n\n> ```\n> two\n> ```\n\n```mermaid\npie\n```', {
    onMediaComment,
  })
  await settled()
  const comments = view.scrollDOM.querySelectorAll<HTMLElement>('.folio-code-layer .fr-comment')
  expect(comments).toHaveLength(2)
  comments[1].click()
  expect(onMediaComment.mock.lastCall![0].quote).toContain('two')
  // The buttons follow their block when the text before it changes.
  view.dispatch({ changes: { from: 0, insert: 'new\n\n' } })
  await settled()
  view.scrollDOM.querySelector<HTMLElement>('.folio-code-layer .fr-comment')!.click()
  expect(onMediaComment.mock.lastCall![0].quote).toBe('```js\none\n```')
})
