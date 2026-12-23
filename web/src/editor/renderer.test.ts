import { expect, it, vi } from 'vitest'
import type { Job } from './renderer.worker'

const worker = { postMessage: vi.fn(), onmessage: async (_: { data: Job }) => {} }
vi.stubGlobal('self', worker)
await import('./renderer.worker')

async function html(source: string) {
  await worker.onmessage({ data: { kind: 'note', source, dark: false, fragment: '' } })
  return worker.postMessage.mock.lastCall![0].result.replace(/ disabled=""|=""|\n/g, '')
}
const open = '<input type="checkbox">'
const done = '<input checked type="checkbox">'

it('draws the boxes of tasks in a list', async () => {
  expect(await html('- [ ] Pack\n- [x] Book')).toBe(`<ul><li>${open} Pack</li><li>${done} Book</li></ul>`)
})

it.each([
  ['[] Call', `<p>${open} Call</p>`],
  ['- [] Call', `<ul><li>${open} Call</li></ul>`],
  [
    'Soon:\n[x] Call *now*\n[ ] Pay\nLater',
    `<p>Soon:<br>${done} Call <em>now</em><br>${open} Pay<br>Later</p>`,
  ],
])('draws the boxes of tasks without a list in %j', async (source, expected) => {
  expect(await html(source)).toBe(expected)
})

it.each([
  ['`[ ]` code', '<code>[ ]</code> code'],
  ['see [ ] here', 'see [ ] here'],
  ['[x](https://example.com)', '>x</a>'],
  ['| A |\n| --- |\n| [x] **B** |', '<td>[x] <strong>B</strong></td>'],
])('keeps other brackets in %j', async (source, expected) => {
  const result = await html(source)
  expect(result).toContain(expected)
  expect(result).not.toContain('<input')
})

it.each([
  ['one\ntwo', '<p>one<br>two</p>'],
  ['> one\n> two', '<blockquote><p>one<br>two</p></blockquote>'],
])('keeps the lines of a paragraph apart, as the editor does, in %j', async (source, expected) => {
  expect(await html(source)).toBe(expected)
})

it.each([
  ['Go #trip/hiking, #7 `#no`', '<p>Go <a data-tag="trip/hiking">#trip/hiking</a>, #7 <code>#no</code></p>'],
  ['a#b [see #x](y.md)', '<p>a#b <a href="y.md">see #x</a></p>'],
  [
    '- {{Where *to*?}} `{{no}}` {{ }}',
    '<ul><li><span data-blank>Where *to*?</span> <code>{{no}}</code> {{ }}</li></ul>',
  ],
])('marks tags and blanks in %j', async (source, expected) => {
  expect(await html(source)).toBe(expected)
})
