import { EditorState, type TransactionSpec } from '@codemirror/state'
import { expect, it } from 'vitest'
import { markdownSupport } from '../../markdown/grammar'
import { joinPicture, moveMedia, removeBlock } from './mediaDrag'

type Change = (
  state: EditorState,
  find: (media: string) => { from: number; to: number },
) => TransactionSpec | null
// Applies a change to `media`, which stays selected, and returns the text.
function apply(lines: string[], media: string, change: Change) {
  const state = EditorState.create({ doc: lines.join('\n'), extensions: markdownSupport })
  const text = lines.join('\n')
  const spec = change(state, (found) => ({
    from: text.indexOf(found),
    to: text.indexOf(found) + found.length,
  }))
  if (!spec) return null
  const next = state.update(spec).state
  const { from, to } = next.selection.main
  expect(next.sliceDoc(from, to)).toBe(media)
  return next.doc.toString().split('\n')
}
// Moves the media on line `source` after line `after`.
const move = (lines: string[], source: number, after: number) =>
  apply(lines, lines[source - 1].trim(), (state, find) =>
    moveMedia(state, find(lines[source - 1].trim()), after),
  )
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
  expect(move(doc, 11, 1)).toEqual([
    '---',
    'a: 1',
    '---',
    '![a](a.png)',
    '',
    'Text',
    '',
    '```',
    'x',
    'y',
    '```',
    '',
  ])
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
    apply(['One', '', `${a} ${b} ${c}`, '', 'Two'], media, (state, find) =>
      moveMedia(state, find(media), after),
    )
  expect(out(b, 3)).toEqual(['One', '', `${a} ${c}`, '', b, '', 'Two'])
  expect(out(c, 0)).toEqual([c, '', 'One', '', `${a} ${b}`, '', 'Two'])
})

// Deletes a picture and marks the caret with "‸". `block` is the table or HTML
// around it.
function remove(lines: string[], media: string, block?: string) {
  const doc = lines.join('\n')
  const state = EditorState.create({ doc, extensions: markdownSupport })
  const find = (text: string) => ({ from: doc.indexOf(text), to: doc.indexOf(text) + text.length })
  const next = state.update(removeBlock(state, find(media), block ? find(block) : undefined)).state
  const { head } = next.selection.main
  return (next.sliceDoc(0, head) + '‸' + next.sliceDoc(head)).split('\n')
}

it('deletes a picture with its line and one of the blank lines around it', () => {
  expect(remove(['One', '', a, '', 'Two'], a)).toEqual(['One', '', '‸Two'])
  expect(remove([a, '', 'One'], a)).toEqual(['‸One'])
  expect(remove(['One', '', a], a)).toEqual(['One', '‸'])
  expect(remove([a], a)).toEqual(['‸'])
  expect(remove([a, b, c], b)).toEqual([a, '‸' + c])
  expect(remove(['> One', '> ' + a, '> Two'], a)).toEqual(['> One', '‸> Two'])
})

it('deletes a picture from a gallery, a list item and text', () => {
  expect(remove([`${a} ${b} ${c}`], b)).toEqual([`${a} ${c}‸`])
  expect(remove([`${a} ${b}`], b)).toEqual([`${a}‸`])
  expect(remove(['- one', '  ' + a, '- two'], a)).toEqual(['- one', '‸- two'])
  expect(remove(['- ' + a, '- two'], a)).toEqual(['- ‸', '- two'])
  expect(remove([`See ${a} here`], a)).toEqual(['See ‸here'])
  expect(remove([`${a} here`], a)).toEqual(['‸here'])
  expect(remove([`See ${a}`], a)).toEqual(['See‸'])
  expect(remove([`See [${a}](https://example.com) here`], a)).toEqual(['See ‸here'])
})

it('deletes every other block with its lines', () => {
  const table = ['| A |', '| - |', '| 1 |']
  expect(remove(['One', '', ...table, '', 'Two'], table.join('\n'))).toEqual(['One', '', '‸Two'])
  expect(remove(['One', '', ...table], table.join('\n'))).toEqual(['One', '‸'])
  expect(remove(['- one', '  $$', '  x', '  $$', '- two'], '$$\n  x\n  $$')).toEqual(['- one', '‸- two'])
  expect(remove(['> One', '> $$', '> x', '> $$'], '$$\n> x\n> $$')).toEqual(['> One‸'])
  expect(remove(['- $$', '  x', '  $$'], '$$\n  x\n  $$')).toEqual(['- ‸'])
  expect(remove(['See $x$ here'], '$x$')).toEqual(['See ‸here'])
  expect(remove([`${a} ${b}`, '', 'One'], `${a} ${b}`)).toEqual(['‸One'])
})

it('deletes a picture from a table and from HTML', () => {
  const table = ['| A | B |', '| - | - |', `| ${a} | ${b} |`]
  expect(remove(table, a, table.join('\n'))).toEqual(['| A | B |', '| - | - |', `| | ${b} |‸`])
  const img = '<img src="a.png">'
  const pair = `<p>${img}<img src="b.png"></p>`
  expect(remove([pair, '', 'One'], img, pair)).toEqual(['<p><img src="b.png"></p>‸', '', 'One'])
  const alone = `<p align="center">\n  ${img}\n</p>`
  expect(remove(['One', '', alone, '', 'Two'], img, alone)).toEqual(['One', '', '‸Two'])
  const caption = `<figure>\n${img}\n<figcaption>Hi</figcaption>\n</figure>`
  expect(remove([caption], img, caption)).toEqual(['<figure>', '<figcaption>Hi</figcaption>', '</figure>‸'])
})
