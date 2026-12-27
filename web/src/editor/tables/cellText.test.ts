import { describe, expect, it } from 'vitest'
import { tableSpan } from './cellText'

describe('a selection in a table', () => {
  const source = '| Trail | Notes |\n| --- | --- |\n| North | 🌲 **Blue** path |\n| East | a\\|b |'
  it('maps partial formatted selections and UTF-16 offsets', () => {
    const point = { row: 1, col: 1, text: '🌲 Blue path' }
    const span = tableSpan(source, { ...point, offset: 3 }, { ...point, offset: 7 })!
    expect(source.slice(span.from, span.to)).toBe('Blue')
  })
  it('preserves separators and escapes across cells, in source order', () => {
    const span = tableSpan(
      source,
      { row: 0, col: 1, text: 'Notes', offset: 2 },
      { row: 2, col: 1, text: 'a|b', offset: 2 },
    )!
    expect(source.slice(span.from, span.to)).toBe(
      'tes |\n| --- | --- |\n| North | 🌲 **Blue** path |\n| East | a\\|',
    )
  })
  it('keeps editor Markdown literal and ignores empty spans', () => {
    const point = { row: 1, col: 1, text: '🌲 **Blue** path', offset: 3, editing: true }
    const span = tableSpan(source, point, { ...point, offset: 11 })!
    expect(source.slice(span.from, span.to)).toBe('**Blue**')
    expect(tableSpan(source, point, point)).toBeUndefined()
  })

  // The first text is the Markdown of a cell and the second one what it shows.
  it.each([
    ['Fox<br>brown', 'Foxbrown', 'brown', 'brown'],
    ['one<br>two<br>red', 'onetwored', 'red', 'red'],
    ['[Docs](https://x.com/a.b "see"). See', 'Docs. See', '. See', '. See'],
    ['[www.x.com](https://y.com) red', 'www.x.com red', 'x.com', 'x.com'],
    ['[[Tools\\|My tools]] sold', 'My tools sold', 'tools sold', 'tools]] sold'],
    ['[[Tools]] sold', 'Tools sold', 'sold', 'sold'],
    ['![a cat](cat.png) a cat', ' a cat', 'a cat', 'a cat'],
    ['a\\|b \\* *c*', 'a|b * c', '* c', '* *c'],
    ['A &amp; amp', 'A & amp', 'amp', 'amp'],
    ['<u>u</u> [x] red', 'u [x] red', '[x] red', '[x] red'],
    ['- 5 and 5', '- 5 and 5', '5 and', '5 and'],
  ])('finds its Markdown in %j', (markdown, text, selected, expected) => {
    const table = `| A |\n| --- |\n| ${markdown} |`
    const point = { row: 1, col: 0, text }
    const offset = text.lastIndexOf(selected)
    const span = tableSpan(table, { ...point, offset }, { ...point, offset: offset + selected.length })!
    expect(table.slice(span.from, span.to)).toBe(expected)
  })

  it('finds text in the input of a cell with escaped pipes', () => {
    const point = { row: 1, col: 0, text: 'a|b<br>c|d', editing: true }
    const table = '| A |\n| --- |\n| a\\|b<br>c\\|d |'
    const span = tableSpan(table, { ...point, offset: 7 }, { ...point, offset: 10 })!
    expect(table.slice(span.from, span.to)).toBe('c\\|d')
  })
})
