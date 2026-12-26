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
  view.contentDOM.querySelector<HTMLElement>('[aria-label="Copy code"], [title="Copy code"]')!.click()
  await settled()
  expect(writeText).toHaveBeenCalledWith(code)
})
