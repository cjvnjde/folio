// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { fillImage, imagePlace, showImage } from './pictureSlot'
import { openEditor } from '../testing/testMount'

const link = '![A lake](assets/A%20lake.png)'

let editor: Awaited<ReturnType<typeof openEditor>>
afterEach(() => editor.close())

// What the server puts there while the note is closed has to be what the editor does.
it.each([
  ['a page without text', '‸', `${link}\n\n`],
  ['a paragraph', 'one‸\n\ntwo', `one\n\n${link}\n\n\ntwo`],
  ['an empty line', 'one\n\n‸\n\ntwo', `one\n\n${link}\n\n\ntwo`],
  ['a list', '- one‸ \n- two', `- one\n  ${link}\n- two`],
  ['a quote', '> one‸\n> two', `> one\n> ${link}\n> two`],
  ['a callout', '> [!note] Title‸\n> one', `> [!note] Title\n> ${link}\n> one`],
  ['an empty line of a callout', '> [!note]\n> ‸\n\none', `> [!note]\n> ${link}\n\none`],
  ['a list in a quote', '> - one‸', `> - one\n>   ${link}`],
  [
    'a collapsible block',
    '<details>\n<summary>More</summary>\n\none‸\n\n</details>',
    `<details>\n<summary>More</summary>\n\none\n\n${link}\n\n\n</details>`,
  ],
  ['a file with Windows line breaks', 'one\r\n- two‸\r\n', `one\r\n- two\r\n  ${link}\r\n`],
  ['a paragraph with Windows line breaks', 'one\r\ntwo‸', `one\r\ntwo\r\n\r\n${link}\r\n\r\n`],
])('has a place in %s', async (_name, marked, want) => {
  const [head, tail] = marked.split('‸')
  const text = head + tail
  editor = await openEditor(text)
  await editor.do((view) => {
    view.dispatch({ selection: { anchor: head.replaceAll('\r', '').length } })
    showImage(view)
  })
  const { from, to, before = '', after = '' } = imagePlace(editor.view)!
  const there = text.slice(0, from) + before + link + after + text.slice(to)
  await editor.do((view) => fillImage(view, link))
  expect(there).toBe(editor.handle.getText())
  expect(there).toBe(want)
})
