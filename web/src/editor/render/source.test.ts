import { Text } from '@codemirror/state'
import { expect, it } from 'vitest'
import { markdownSupport } from '../../markdown/grammar'
import { partOf, readBlock } from './source'

/** The part between two "¦". */
function part(marked: string) {
  const [before, inside, after] = marked.split('¦')
  const text = before + inside + after
  const span = { from: before.length, to: before.length + inside.length }
  return partOf(Text.of(text.split('\n')), markdownSupport.language.parser.parse(text), span)
}

it('gives a part of a note the addresses of its links', () => {
  expect(part('Start\n\n¦[One][a]¦\n\n[a]: https://example.com')).toBe('[One][a]\n\n[a]: https://example.com')
  expect(part('Start\n\n¦[One][a]\n\n[a]: b.md¦\n\nEnd')).toBe('[One][a]\n\n[a]: b.md')
})

it('gives a chart the table that it has in the note', () => {
  const chart = '```folio-chart\ntype: bar\n```'
  const drawn = part(`| A | B |\n| - | - |\n| x | 1 |\n\n%% out %%\n\n¦Text\n\n${chart}¦\n\nEnd`)
  const [, info, code] = /^Text\n\n~~~(\S+)\n(.*)\n~~~$/.exec(drawn)!
  const block = readBlock(info, code)!
  expect(block).toMatchObject({ kind: 'chart', source: 'type: bar' })
  expect(JSON.stringify(block.table)).toContain('"x"')
})

it('leaves out comments, and makes small numbers of footnotes', () => {
  expect(part('Before\n\n¦Some %%hidden%% words.[^1]¦\n\n[^1]: Text')).toBe('Some  words.<sup>1</sup>')
})

it('ignores invalid JSON in drawn-* fences', () => {
  expect(readBlock('drawn-view', 'not json')).toBeUndefined()
  expect(readBlock('drawn-chart', '{broken')).toBeUndefined()
})
