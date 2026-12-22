import { EditorState, type TransactionSpec } from '@codemirror/state'
import { expect, it } from 'vitest'
import { markdownSupport } from './markdown'
import { joinPicture, moveMedia } from './mediaDrag'

type Change = (state: EditorState, find: (media: string) => { from: number; to: number }) => TransactionSpec | null
// Applies a change to `media`, which stays selected, and returns the text.
function apply(lines: string[], media: string, change: Change) {
  const state = EditorState.create({ doc: lines.join('\n'), extensions: markdownSupport })
  const text = lines.join('\n')
  const spec = change(state, (found) => ({ from: text.indexOf(found), to: text.indexOf(found) + found.length }))
  if (!spec) return null
  const next = state.update(spec).state
  const { from, to } = next.selection.main
  expect(next.sliceDoc(from, to)).toBe(media)
  return next.doc.toString().split('\n')
}
// Moves the media on line `source` after line `after`.
const move = (lines: string[], source: number, after: number) =>
  apply(lines, lines[source - 1].trim(), (state, find) => moveMedia(state, find(lines[source - 1].trim()), after))
const join = (lines: string[], media: string, target: string, before: boolean) =>
  apply(lines, media, (state, find) => joinPicture(state, find(media), find(target), before))

it('moves a picture between paragraphs and keeps one blank line around it', () => {
  const doc = ['One', '', '![a](a.png)', '', 'Two', '', 'Three']
  expect(move(doc, 3, 5)).toEqual(['One', '', 'Two', '', '![a](a.png)', '', 'Three'])
  expect(move(doc, 3, 0)).toEqual(['![a](a.png)', '', 'One', '', 'Two', '', 'Three'])
  expect(move(doc, 3, 7)).toEqual(['One', '', 'Two', '', 'Three', '', '![a](a.png)'])
})

it('ignores a drop at the same place', () => {
  const doc = ['One', '', '![a](a.png)', '', 'Two']
  expect(move(doc, 3, 2)).toBeNull()
  expect(move(doc, 3, 3)).toBeNull()
})

it('joins a list item and leaves one with its indentation removed', () => {
  expect(move(['- one', '- two', '', '![a](a.png)'], 4, 1)).toEqual(['- one', '  ![a](a.png)', '- two', ''])
  expect(move(['- [ ] task', '', '![a](a.png)'], 3, 1)).toEqual(['- [ ] task', '      ![a](a.png)', ''])
  expect(move(['- one', '  ![a](a.png)', '- two', '', 'Text'], 2, 5)).toEqual([
    '- one',
    '- two',
    '',
    'Text',
    '',
    '![a](a.png)',
  ])
})

it('never lands inside code or front matter', () => {
  const doc = ['---', 'a: 1', '---', 'Text', '', '```', 'x', 'y', '```', '', '![a](a.png)']
  expect(move(doc, 11, 1)).toEqual(['---', 'a: 1', '---', '![a](a.png)', '', 'Text', '', '```', 'x', 'y', '```', ''])
  expect(move(doc, 11, 7)?.slice(5, 10)).toEqual(['![a](a.png)', '', '```', 'x', 'y'])
})

const a = '![a](a.png)',
  b = '![b](b.png)',
  c = '![c](c.png)'

it('puts a picture beside another one, on its line', () => {
  const apart = ['One', '', a, '', b, '', 'Two']
  expect(join(apart, b, a, false)).toEqual(['One', '', `${a} ${b}`, '', 'Two'])
  expect(join(apart, b, a, true)).toEqual(['One', '', `${b} ${a}`, '', 'Two'])
  expect(join(['- one', '  ' + a, '', b], b, a, false)).toEqual(['- one', `  ${a} ${b}`, ''])
})

it('reorders a gallery', () => {
  const row = [`${a} ${b} ${c}`]
  expect(join(row, c, a, true)).toEqual([`${c} ${a} ${b}`])
  expect(join(row, a, c, false)).toEqual([`${b} ${c} ${a}`])
  expect(join(row, b, a, true)).toEqual([`${b} ${a} ${c}`])
  expect(join(row, a, b, true)).toBeNull()
  expect(join(row, b, a, false)).toBeNull()
})

it('moves a picture out of a gallery', () => {
  const out = (media: string, after: number) =>
    apply(['One', '', `${a} ${b} ${c}`, '', 'Two'], media, (state, find) => moveMedia(state, find(media), after))
  expect(out(b, 3)).toEqual(['One', '', `${a} ${c}`, '', b, '', 'Two'])
  expect(out(c, 0)).toEqual([c, '', 'One', '', `${a} ${b}`, '', 'Two'])
})
