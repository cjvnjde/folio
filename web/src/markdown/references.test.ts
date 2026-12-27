import { Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { markdownSupport } from './grammar'
import { linkAddress } from './references'

/** Where the link at the end of a text leads. */
function address(text: string) {
  const tree = markdownSupport.language.parser.parse(text)
  let link = tree.resolveInner(text.length, -1)
  while (link.name !== 'Link' && link.name !== 'Image') link = link.parent!
  return linkAddress(tree, Text.of(text.split('\n')), link)
}

it('takes the address of the link itself first', () => {
  expect(address('[a]: one.md\n\n[a](two.md)')).toBe('two.md')
})

describe('a reference link', () => {
  const target = (text: string, label: string) => address(`${text}\n\n[words][${label}]`)

  it('leads to the first definition of its label, however it is spaced or cased', () => {
    const text = '[Trail  Map]: one.md\n[trail map]: two.md\n\n> [quoted]: three.md'
    expect(target(text, 'trail map')).toBe('one.md')
    expect(target(text, ' Trail\n Map ')).toBe('one.md')
    expect(target(text, 'Quoted')).toBe('three.md')
  })
  it('can have its label as its words', () => {
    for (const link of ['[a]', '[a][]', '![a]']) expect(address(`[a]: b.md\n\n${link}`)).toBe('b.md')
  })
  it('leads nowhere without a definition, or with one in code', () => {
    expect(target('```\n[a]: b.md\n```', 'a')).toBeUndefined()
  })
})
