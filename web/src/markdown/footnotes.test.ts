import { Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { footnoteMarkers, footnoteText, footnoteTexts, nextNumber } from './footnotes'
import { markdownSupport } from './grammar'

const read = (text: string) => {
  const doc = Text.of(text.split('\n'))
  return [markdownSupport.language.parser.parse(text), doc] as const
}

describe('the text of a footnote', () => {
  const start = (text: string, label = '1') => footnoteText(...read(text), label)?.from
  const lines = (text: string, label = '1') =>
    footnoteText(...read(text), label)?.lines.map((line) => line.text)

  it('is not where the footnote is only mentioned', () => {
    expect(start('See [^1]: it helps.\n\n[^1]: The text.')).toBe(21)
    expect(start('See[^a.b]\n\n[^axb]: No.\n  [^a.b]: Yes.', 'a.b')).toBe(25)
    expect(start('See[^Note]\n\n[^note]: Yes.', 'NOTE')).toBe(12)
  })
  it('is not looked up in code', () => {
    expect(start('```\n[^1]: Example\n```\n\n[^1]: The text.')).toBe(23)
    expect(start('```\n[^1]: Example\n```')).toBeUndefined()
  })
  it('can be one word, and have more lines', () => {
    expect(lines('[^1]: word\n[^2]: two words')).toEqual(['word'])
    expect(lines('[^1]: one\n    two\n\n    three\n\nAfter')).toEqual(['one', 'two', '', 'three'])
    expect(lines('[^1]: one and\nmore\n- list')).toEqual(['one and', 'more'])
    expect(lines('[^1]:')).toEqual([''])
    expect(lines('> [^1]: a b\n>     c\n\nAfter')).toEqual(['a b', 'c'])
  })
  it('ends where something else starts', () => {
    const ends = (text: string) => footnoteTexts(...read(text)).map(({ to }) => text.slice(0, to))
    expect(ends('[^1]: a b\n\nAfter')).toEqual(['[^1]: a b'])
    expect(ends('[^1]: a b\n# After')).toEqual(['[^1]: a b'])
    expect(ends('[^1]: a\n[^2]: b')).toEqual(['[^1]: a', '[^1]: a\n[^2]: b'])
    expect(ends('- Text\n[^1]: a b')).toEqual(['- Text\n[^1]: a b'])
  })
})

it('finds the markers in the text', () => {
  const found = footnoteMarkers(...read('A[^1] `[^1]` b[^x][^1]\n\n[^1]: See[^2]'), '1')
  expect(found.map(({ from }) => from)).toEqual([1, 18])
})

it('is no picture behind a "!", which only makes one with an address', () => {
  const kinds = (text: string) => {
    const found: string[] = []
    read(text)[0].iterate({
      enter({ name }) {
        if (/^(?:Footnote|Image)$/.test(name)) found.push(name)
      },
    })
    return found
  }
  expect(kinds('Wow![^1]')).toEqual(['Footnote'])
  expect(kinds('![^1](a.png)')).toEqual(['Image'])
})

it('counts on from the highest number', () => {
  expect(nextNumber(...read('Text'))).toBe(1)
  expect(nextNumber(...read('A[^7] b[^note]\n\n[^3]: c\n\n`[^90]`'))).toBe(8)
  expect(nextNumber(...read('A\n\n[^3]: c'))).toBe(4)
})
