import { Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { markdownSupport } from './grammar'
import { footnoteStart, referenceTarget } from './references'

const read = (text: string) => {
  const doc = Text.of(text.split('\n'))
  return [markdownSupport.language.parser.parse(text), doc] as const
}

describe('a reference link', () => {
  const target = (text: string, label: string) => referenceTarget(...read(text), label)

  it('leads to the first definition of its label, however it is spaced or cased', () => {
    const text = '[Trail  Map]: one.md\n[trail map]: two.md\n\n> [quoted]: three.md'
    expect(target(text, 'trail map')).toBe('one.md')
    expect(target(text, ' Trail\n Map ')).toBe('one.md')
    expect(target(text, 'Quoted')).toBe('three.md')
  })
  it('leads nowhere without a definition, or with one in code', () => {
    expect(target('```\n[a]: b.md\n```', 'a')).toBeUndefined()
  })
})

describe('a footnote', () => {
  const start = (text: string, mark = '[^1]') => footnoteStart(...read(text), mark)

  it('leads to its text, not to where it is only mentioned', () => {
    expect(start('See [^1]: it helps.\n\n[^1]: The text.')).toBe(21)
    expect(start('See[^a.b]\n\n[^axb]: No.\n  [^a.b]: Yes.', '[^a.b]')).toBe(25)
  })
  it('is not looked up in code', () => {
    expect(start('```\n[^1]: Example\n```\n\n[^1]: The text.')).toBe(23)
    expect(start('```\n[^1]: Example\n```')).toBeNull()
  })
})
