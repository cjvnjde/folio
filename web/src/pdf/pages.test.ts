// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { breakAt, paginate, splitTable } from './pages'

it.each([
  ['at the line that is cut', 10, 0, 5, 5],
  ['a line sooner, so that two are on the next page', 10, 0, 9, 8],
  ['before the paragraph, if only one line would stay', 10, 0, 1, 0],
  ['before a paragraph of three lines', 3, 0, 2, 0],
  ['at the only line', 1, 0, 0, 0],
  ['on a later page', 60, 40, 50, 50],
])('breaks a paragraph %s', (_, count, first, cut, expected) => {
  expect(breakAt(count, first, cut)).toBe(expected)
})

const table = (rows: number) => {
  const host = document.createElement('div')
  host.innerHTML = `<table><thead><tr><th>Name</th></tr></thead><tbody>${Array.from(
    { length: rows },
    (_, i) => `<tr><td>${i + 1}</td></tr>`,
  ).join('')}</tbody></table>`
  return host
}
const texts = (host: HTMLElement) =>
  [...host.querySelectorAll('table')].map((one) => [...one.rows].map((row) => row.textContent))

it('repeats the names of the columns in the next part of a table', () => {
  const host = table(4)
  const first = host.querySelector('table')!
  splitTable(first, first.rows[3])
  expect(texts(host)).toEqual([
    ['Name', '1', '2'],
    ['Name', '3', '4'],
  ])
})

// jsdom has no layout. Here each element is as high as its data says or as what is in it, below
// the one before.
beforeEach(() => {
  const heightOf = (element: Element): number =>
    element.children.length && !element.hasAttribute('data-high')
      ? [...element.children].reduce((sum, child) => sum + marginOf(child) + heightOf(child), 0)
      : Number(element.getAttribute('data-high') ?? 0)
  const marginOf = (element: Element) => Number.parseFloat((element as HTMLElement).style?.marginTop) || 0
  const topOf = (element: Element): number => {
    if (!element.parentElement || element.hasAttribute('data-page')) return 0
    let top = topOf(element.parentElement) + marginOf(element)
    for (let before = element.previousElementSibling; before; before = before.previousElementSibling)
      top += marginOf(before) + heightOf(before)
    return top
  }
  const box = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ) {
    return new DOMRect(0, topOf(this), 100, heightOf(this))
  })
  const boxes = vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  return () => [box, boxes].forEach((spy) => spy.mockRestore())
})
vi.stubGlobal(
  'DOMRect',
  class {
    top: number
    bottom: number
    constructor(_left: number, top: number, _width: number, height: number) {
      this.top = top
      this.bottom = top + height
    }
  },
)

const onPage = (page: Element, height: number) =>
  [...page.querySelectorAll('[data-high]')].map((element) => {
    const { top, bottom } = element.getBoundingClientRect()
    expect(Math.floor(top / height)).toBe(Math.floor((bottom - 1) / height))
    return Math.floor(top / height) + 1
  })

function pageWith(html: string) {
  const page = document.createElement('article')
  page.dataset.page = ''
  page.innerHTML = html
  document.body.replaceChildren(page)
  return page
}

it('moves a picture to the next page with the heading before it', () => {
  const page = pageWith(
    '<p data-high="600"></p><h2 data-high="30"></h2><img style="display: block" data-high="500"><p data-high="20"></p>',
  )
  paginate(page, 1000)
  expect(onPage(page, 1000)).toEqual([1, 2, 2, 2])
})

it('leaves alone what fits', () => {
  const page = pageWith(
    '<p data-high="600"></p><img style="display: block" data-high="400"><img style="display: block" data-high="999">',
  )
  const before = page.innerHTML
  paginate(page, 1000)
  expect(page.innerHTML).toBe(before)
  expect(onPage(page, 1000)).toEqual([1, 1, 2])
})

it('splits a long table between its rows', () => {
  const page = pageWith('<p data-high="900"></p>')
  page.append(table(30).firstElementChild!)
  for (const row of page.querySelectorAll('tr')) row.dataset.high = '50'
  paginate(page, 1000)
  const parts = texts(page)
  expect(parts.map((part) => [part.length, part[0], part.at(-1)])).toEqual([
    [2, 'Name', '1'],
    [20, 'Name', '20'],
    [11, 'Name', '30'],
  ])
  const pages = onPage(page, 1000)
  expect([Math.min(...pages), Math.max(...pages)]).toEqual([1, 3])
})
