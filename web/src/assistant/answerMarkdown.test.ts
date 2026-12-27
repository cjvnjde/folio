// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { answerHTML } from './answerMarkdown'

const html = (text: string) => answerHTML(text).trim()
const math = (text: string) => `<p><span data-render="math">${text}</span></p>`
const inline = (text: string) => `<span data-render="inlineMath">${text}</span>`

it.each([
  ['a note writes', '$$\nE = mc^2\n$$', math('E = mc^2')],
  ['models write', '\\[\nE = mc^2\n\\]', math('E = mc^2')],
  ['begins with a minus', 'So\n\\[\na\n- b\n\\]\nholds', `<p>So</p>\n${math('a\n- b')}\n<p>holds</p>`],
  ['is in a line', 'So \\(a_1\\) and $b$', `<p>So ${inline('a_1')} and ${inline('b')}</p>`],
  ['has several lines', 'So $$a\nb$$', `<p>So <span data-render="math">a\nb</span></p>`],
  ['is in a line of its own', 'So \\[ x = 1 \\]', `<p>So <span data-render="math"> x = 1 </span></p>`],
])('reads a formula as %s', (_, text, expected) => {
  expect(html(text)).toBe(expected)
})

it.each([
  ['\\[1\\] and \\[sic\\]', '<p>[1] and [sic]</p>'],
  ['It costs $5 or $6', '<p>It costs $5 or $6</p>'],
  ['It costs $5 now, or 10 $ later', '<p>It costs $5 now, or 10 $ later</p>'],
  ['`\\(a\\)`', '<p><code>\\(a\\)</code></p>'],
])('leaves alone what is no formula: %s', (text, expected) => {
  expect(html(text)).toBe(expected)
})

it('gives a chart the table of the same answer', () => {
  const chart = '| Year | Papers |\n| --- | --- |\n| 2025 | 3 |\n\n```folio-chart\ntype: line\n```'
  const place = document.createElement('div')
  place.innerHTML = html(chart)
  expect(JSON.parse(place.querySelector('[data-fence=drawn-chart]')!.textContent)).toEqual({
    source: 'type: line',
    table: { headers: ['Year', 'Papers'], rows: [['2025', '3']] },
  })
})

it('puts footnotes at the end', () => {
  expect(html('Calm[^1].\n\n[^1]: After *Berg*.').replace(/\n+/g, '')).toBe(
    '<p>Calm<sup>1</sup>.</p><footer><dl><dt>1</dt><dd><p>After <em>Berg</em>.</p></dd></dl></footer>',
  )
})
