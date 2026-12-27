// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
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

it('gets a chosen picture also when the note is left before it is stored', async () => {
  let store = (_: string) => {}
  const onFiles = () => new Promise<string>((resolve) => (store = resolve))
  let text = 'one\r\n\r\ntwo\r\n'
  const editNote = vi.fn(async (_: string, change: (text: string) => string) => {
    text = change(text)
    return { before: '', after: text }
  })
  editor = await openEditor(text, { onFiles, editNote })
  await editor.do((view) => view.dispatch({ selection: { anchor: 3 } }))
  await act(async () => editor.handle.insertBlock('image'))
  const picker = editor.host.querySelector<HTMLInputElement>('.image-slot input[type=file]')!
  Object.defineProperty(picker, 'files', { value: [new File([''], 'A lake.png')] })
  await editor.do(() => picker.dispatchEvent(new Event('change', { bubbles: true })))
  await editor.close()
  // Another device goes on writing.
  text = 'zero\r\n' + text
  store(link)
  await vi.waitUntil(() => editNote.mock.calls.length)
  expect(text).toBe(`zero\r\none\r\n\r\n${link}\r\n\r\n\r\ntwo\r\n`)
})
