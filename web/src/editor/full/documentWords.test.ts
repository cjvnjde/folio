// @vitest-environment jsdom
import { expect, it } from 'vitest'
import type { DocumentView } from '../../api'
import {
  findInSheets,
  findInTexts,
  partWith,
  placesOf,
  rangeIn,
  rangesOf,
  textOf,
  textOfPart,
} from './documentWords'

const element = (html: string) => {
  const element = document.createElement('div')
  element.innerHTML = html
  return element
}

it('reads the same text on the page as in the HTML of a part', () => {
  const html = '<h2>Autumn trip</h2><p>With <b>heavy</b> rain</p><ul><li>Lamp</li><li>Map</li></ul>'
  const onPage = element(
    `<div><h2>Slide</h2><div class="fr-widget">${html}</div><p data-beside>Hidden</p></div><div><p>Notes</p></div>`,
  )
  const part = { name: 'Slide', html, notes: '<p>Notes</p>' }
  expect(textOf(onPage).text).toBe(textOfPart(part, true))
  expect(textOfPart(part, false)).not.toContain('Slide')
})

it('leaves out what lies over a picture', () => {
  const onPage = element('<p>Before<span class="fr-embed"><button>Zoom</button></span> after</p>')
  expect(textOf(onPage).text).toContain('Before after')
})

it('finds words over formats and lines, but not over two blocks that only touch', () => {
  const text = textOf(element('<p>With heavy\n<b>ra</b>in, RAIN</p><p>bow</p>')).text
  expect(findInTexts([text], 'heavy rain')).toHaveLength(1)
  expect(findInTexts([text], 'rain')).toHaveLength(2)
  expect(findInTexts([text], 'rainbow')).toHaveLength(0)
  // What was selected over both has a space or a line break there.
  expect(findInTexts([text], 'RAIN\n\nbow')).toHaveLength(1)
  expect(findInTexts([text], '  ')).toHaveLength(0)
  expect(findInTexts(['a.c abc'], 'a.c')).toHaveLength(1)
})

it('says in which part each match is', () => {
  expect(findInTexts(['rain', 'sun', 'more rain'], 'rain')).toEqual([
    { part: 0, from: 0, to: 4 },
    { part: 2, from: 5, to: 9 },
  ])
})

it('finds each of several words if they are not together', () => {
  expect(placesOf('a ridge in the rain', 'rain ridge')).toEqual([
    [2, 7],
    [15, 19],
  ])
  expect(placesOf('the rain, the ridge', 'the ridge')).toEqual([[10, 19]])
  expect(placesOf('sun', 'rain')).toEqual([])
})

it('finds an accent in both of its forms', () => {
  expect(findInTexts(['Cafe\u0301 and caf\u00e9'], 'CAF\u00c9')).toHaveLength(2)
  expect(findInTexts(['Cafe\u0301 and caf\u00e9'], 'cafe\u0301')).toHaveLength(2)
})

it('finds a quote once, also with other punctuation, and never each of its words', () => {
  const part = textOf(
    element(
      '<p>In the spring, the rain is in the hills.</p><p>It was “the best <b>of all</b> years” in the library.</p>',
    ),
  )
  const found = (words: string, searched = false) => rangesOf(part, { words, searched }).map(String)
  expect(found('"the best of all years" in the library')).toEqual(['the best of all years” in the library'])
  expect(found('the rain … the library')).toEqual(['the rain', 'the library'])
  expect(found('in the')).toEqual(['In the'])
  expect(found('the worst of all rain')).toEqual([])
  expect(found('hills best', true)).toEqual(['hills', 'best'])
})

it('knows the first part with a quote or with searched words', () => {
  const texts = ['the best', 'of all years', 'It was “the best of all years”.']
  expect(partWith(texts, { words: '"the best of all years"' })).toBe(2)
  expect(partWith(texts, { words: 'years best', searched: true })).toBe(0)
  expect(partWith(texts, { words: 'all years' })).toBe(1)
  expect(partWith(texts, { words: 'snow' })).toBeUndefined()
})

it('gives the place of a match on the page', () => {
  const text = textOf(element('<div><p>With <b>heavy</b> rain</p><p>Sun</p></div>'))
  const range = (words: string) => rangeIn(text, ...placesOf(text.text, words)[0])
  expect(String(range('heavy'))).toBe('heavy')
  expect(range('heavy')?.startContainer.parentElement?.tagName).toBe('B')
  expect(String(range('th heavy ra'))).toBe('th heavy ra')
  expect(String(range('Sun'))).toBe('Sun')
  expect(rangeIn(textOf(element('')), 0, 3)).toBeUndefined()
})

it('finds the cells of all sheets', () => {
  const view: DocumentView = {
    format: 'xlsx',
    parts: [
      { name: 'Trips', columns: ['A', 'B'], rows: [{ number: 1, cells: ['Trail', 'Weather'] }] },
      { name: 'Empty' },
      { name: 'Costs', columns: ['A', 'B'], rows: [{ number: 4, cells: ['', 'Rain, rain'] }] },
    ],
  }
  expect(findInSheets(view, 'rain')).toEqual([{ part: 2, from: 0, to: 1 }])
})
