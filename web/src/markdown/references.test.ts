import { Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { markdownSupport } from './grammar'
import { referenceTarget } from './references'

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
