import { expect, it } from 'vitest'
import { checksSpelling, spellingPatches } from './noteSpelling'

const set = (text: string, on: boolean) =>
  spellingPatches(text, on)
    .toSorted((a, b) => b.from - a.from)
    .reduce((now, { from, to, replacement }) => now.slice(0, from) + replacement + now.slice(to), text)

it.each([
  ['Text', true],
  ['', true],
  ['---\nspelling: false\n---\nText', false],
  ['---\nspelling: "false"\n---\nText', false],
  ['---\nspelling: true\n---\nText', true],
  ['---\nspelling: British\n---\nText', true],
  ['---\nstatus: spelling\n---\nspelling: false', true],
  ['spelling: false', true],
  // It is not finished, so it says nothing yet.
  ['---\nspelling: false\nstatus: [\n---\nText', true],
])('reads from %j whether the spelling is checked: %o', (text, checked) => {
  expect(checksSpelling(text)).toBe(checked)
})

it.each([
  'Text 😀  \n',
  '',
  '\uFEFFText\r\nMore',
  '---\nstatus: open # now\nextra:\n  a: 1\n---\nText',
  '---\r\ntags: [a, b]\r\n---\r\nText',
  '---\n\nHello world',
])('is turned off and on again without any other change: %j', (text) => {
  const off = set(text, false)
  expect(checksSpelling(off)).toBe(false)
  expect(set(off, false)).toBe(off)
  expect(set(off, true)).toBe(text)
})

it('does not touch properties that it can not read', () => {
  expect(() => spellingPatches('---\nstatus: [\n---\nText', false)).toThrow('Source mode')
})
