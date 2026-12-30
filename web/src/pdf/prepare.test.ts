// @vitest-environment jsdom
import { expect, it } from 'vitest'
import type { Entry } from '../api'
import { pageAddress } from '../vault/address'
import { continueLines, plain, splitLetters } from './prepare'

const id = '0190a5b2-7c3d-7e4f-8a9b-0c1d2e3f4a5b'
const entries = [{ id, path: 'Trips/🏔 Alps.md', kind: 'note' }] as Entry[]
const alps = pageAddress(entries[0], entries)

function after(html: string) {
  const page = document.createElement('div')
  page.innerHTML = html
  plain(page, entries)
  return page.innerHTML
}

it.each([
  ['a website', '<a href="https://example.com/a?b">Site</a>', '<a href="https://example.com/a?b">Site</a>'],
  [
    'an address for mail',
    '<a href="mailto:a@example.com">Mail</a>',
    '<a href="mailto:a@example.com">Mail</a>',
  ],
])('keeps a link to %s', (_, html, expected) => expect(after(html)).toBe(expected))

it.each([
  ['the name of a note', `<a href="${location.origin}${alps}">the plan</a>`, 'the plan'],
  ['its address', `<a href="${alps}">${location.origin}${alps}</a>`, '🏔 Alps'],
  ['the address of something else', `<a href="/files">${location.origin}/files</a>`, 'Folio'],
  ['a script', '<a href="javascript:alert(1)">run</a>', 'run'],
  ['a link to a note', '<button class="fr-link">Alps</button>', 'Alps'],
])('has only text for %s', (_, html, text) => {
  const result = after(html)
  expect(result).toBe(`<span class="">${text}</span>`)
  expect(result).not.toContain(location.host)
})

it('leaves out the tools and opens what is folded', () => {
  expect(after('<div class="fr-block-tools">x</div><details><summary>A</summary>B</details>')).toBe(
    '<details open=""><summary>A</summary>B</details>',
  )
})

it('writes the capitals that the styles only show', () => {
  expect(after('<table><tbody><tr><th>due</th></tr></tbody></table>')).toContain('due')
  expect(after('<div class="fr-view"><table><tbody><tr><th>due</th></tr></tbody></table></div>')).toContain(
    'Due',
  )
  expect(after('<span class="callout-name">TIP</span>')).toContain('Tip')
  const empty = document.createElement('div')
  empty.innerHTML = '<span class="callout-name"></span>'
  empty.firstChild!.appendChild(document.createTextNode(''))
  empty.firstChild!.appendChild(document.createTextNode('NOTE'))
  expect(() => {
    const html = document.createElement('div')
    html.appendChild(empty)
    after(html.innerHTML)
  }).not.toThrow()
})

it('has spaces for tabs in code, up to the next stop', () => {
  expect(after('<pre>\tif\n<b>ab</b>\tc</pre>')).toBe('<pre>    if\n<b>ab</b>  c</pre>')
})

it('puts each stretch of letters that a font does not have in an element', () => {
  const page = document.createElement('p')
  page.append('Tokyo 東京 and 京都')
  splitLetters(page, () => (char) => char < 0x3000)
  expect(page.innerHTML).toBe('Tokyo <span>東京</span> and <span>京都</span>')
})

it('strikes and underlines all of a text, also the links and the bold words in it', () => {
  const page = document.body.appendChild(document.createElement('div'))
  page.innerHTML = `<p style="text-decoration-line: line-through">Buy <b>two</b>
    <a style="text-decoration-line: underline">big <i>red</i></a>
    <code style="display: inline-block">boats</code></p><b>Next</b>`
  continueLines(page)
  const lines = ['p > b', 'a', 'i', 'code', 'p + b'].map(
    (part) => page.querySelector<HTMLElement>(part)!.style.textDecorationLine,
  )
  expect(lines).toEqual(['line-through', 'underline line-through', 'underline line-through', '', ''])
  page.remove()
})
