import { describe, expect, it, vi } from 'vitest'
import { headings } from '../../markdown/headings'
import type { Job, PrintJob } from './renderer.worker'

const worker = { postMessage: vi.fn(), onmessage: async (_: { data: Job | PrintJob }) => {} }
vi.stubGlobal('self', worker)
await import('./renderer.worker')

async function html(source: string, fragment = '', kind: Job['kind'] = 'note') {
  await worker.onmessage({ data: { kind, source, dark: false, fragment } })
  const { result, error } = worker.postMessage.mock.lastCall![0]
  return error ?? result.replace(/ disabled=""|=""|\n/g, '')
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

it('draws an equation with lines that begin like a list', async () => {
  expect(await html('So\n$$\na\n- b\n\n= c\n$$\nholds')).toBe(
    '<p>So</p><p><span data-render="math">a- b= c</span></p><p>holds</p>',
  )
})

it('formats highlighted text', async () => {
  expect(await html('==a **b** `c`==')).toBe('<p><mark>a <strong>b</strong> <code>c</code></mark></p>')
})

it('keeps the text of a footnote, even if it is one word', async () => {
  const note = 'See[^1].\n\n[^1]: Here\n\n[site]: https://example.org\n\n[site]'
  expect(await html(note)).toBe(
    '<p>See[^1].</p><p>[^1]: Here</p><p><a href="https://example.org">site</a></p>',
  )
})

describe('a section of a note', () => {
  const note =
    '# Same\n\none\n\n> # Same\n>\n> two\n>\n> ## Deep\n>\n> # Next\n\n- # Item\n\n  three\n\n# Same\n\nfour'

  it('has the same anchor as in the list of headings', async () => {
    const slugs = headings(note).map((heading) => heading.slug)
    expect(slugs).toEqual(['same', 'same-1', 'deep', 'next', 'item', 'same-2'])
    expect(await html(note, 'same-2')).toBe('<h1>Same</h1><p>four</p>')
    expect(await html(note, 'Same')).toMatch(/^<h1>Same<\/h1><p>one<\/p>/)
  })
  it('can start in a quote or a list, and ends with it', async () => {
    expect(await html(note, 'same-1')).toBe('<h1>Same</h1><p>two</p><h2>Deep</h2>')
    expect(await html(note, 'Item')).toBe('<h1>Item</h1><p>three</p>')
  })
  it('is reported when it is missing', async () => {
    expect(await html(note, 'Other')).toBe('Heading not found')
  })
})

it.each([
  ['in a quote', '| A | B |\n> | - | - |\n> | 1 | 2 |'],
  ['in a nested quote', 'A | B\n> >-- | --\n> >1 | 2'],
  ['in a list that is indented by a tab', '| A | B |\n\t| - | - |\n\t| 1 | 2 |'],
  ['deep in a list', '| A | B |\n      | - | - |\n      | 1 | 2 |'],
])('draws a table %s', async (_, source) => {
  expect(await html(source, '', 'table')).toBe(
    '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
  )
})

describe('for a PDF', () => {
  async function print(source: string, fragment = ''): Promise<string[]> {
    await worker.onmessage({ data: { kind: 'print', source, fragment } })
    const { result, error } = worker.postMessage.mock.lastCall![0]
    return error ?? result
  }

  it('says which language a block of code has', async () => {
    const [html] = await print('```ts\nconst a = 1 < 2\n```\n\n```mermaid\nflowchart TD\n```\n')
    expect(html).toContain('<span data-fence="ts">const a = 1 &lt; 2</span>')
    expect(html).toContain('<span data-render="mermaid">flowchart TD</span>')
  })

  it('has all of a long note, in parts', async () => {
    const count = 20_000
    const parts = await print(Array.from({ length: count }, (_, i) => `Paragraph ${i}\n\n`).join(''))
    expect(parts.length).toBeGreaterThan(10)
    expect(parts.join('').match(/<p>Paragraph/g)).toHaveLength(count)
    for (const part of parts) expect(part.match(/<p>/g)!.length).toBe(part.match(/<\/p>/g)!.length)
  })

  it('never splits what stands in an open HTML element', async () => {
    const long = Array.from({ length: 3000 }, (_, i) => `Line ${i}\n\n`).join('')
    const parts = await print(`Before\n\n<details>\n<summary>More</summary>\n\n${long}</details>\n\nAfter\n`)
    const part = parts.find((one) => one.includes('<details>'))!
    expect(part).toContain('Line 2999')
    expect(part).toContain('</details>')
  })
})
