// @vitest-environment jsdom
import katex from 'katex'
import { expect, it } from 'vitest'
import { fromField } from './equationLatex'
import { basics, menus } from './equationSymbols'
import { fitsField } from './testing'

const groups = menus.flatMap(({ groups }) => groups)
// The button for words writes nothing before there are any.
const parts = [...basics, ...groups.flatMap(({ parts }) => parts)].filter(({ name }) => name !== 'Text')

it.each(parts.map(({ latex }) => latex))('puts in %s, which the note and the field can show', (latex) => {
  const written = fromField(latex.replace('#@', 'x').replaceAll('#?', '\\placeholder{}'))
  expect(() => katex.renderToString(written, { displayMode: true, strict: 'error' })).not.toThrow()
  expect(fitsField(written)).toBe(true)
})

it('has every part once in the toolbar, with a name', () => {
  const all = [...basics, ...groups.flatMap(({ parts }) => parts)]
  expect(new Set(all.map(({ latex }) => latex)).size).toBe(all.length)
  expect(all.every(({ name }) => name)).toBe(true)
  for (const { parts } of groups) expect(new Set(parts.map(({ name }) => name)).size).toBe(parts.length)
})
