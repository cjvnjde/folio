import { history, undo } from '@codemirror/commands'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import { expect, it } from 'vitest'
import { markdownSupport } from '../../markdown/grammar'
import { goalAfter, ownRows, putMedia, removeBlock, spacing, type Goal } from './mediaMoves'
import { dropPlace } from './moveBlocks'

const stateOf = (lines: string[]) =>
  EditorState.create({ doc: lines.join('\n'), extensions: [markdownSupport, history()] })
const spanOf = (state: EditorState, text: string) => {
  const from = state.doc.toString().indexOf(text)
  if (from < 0) throw new Error(`"${text}" is not in the note`)
  return { from, to: from + text.length }
}
// Puts media at a goal and returns the lines. It is selected there, and one undo takes it all
// back.
function put(state: EditorState, text: string, goal: Goal | null, moved = true) {
  const move =
    goal && putMedia(state, { text, source: moved ? spanOf(state, text) : undefined }, goal, 'move.drop')
  if (!move) return null
  let next = state
  const dispatch = (...specs: TransactionSpec[]) => (next = next.update(...specs).state)
  dispatch(...move.specs)
  const { from, to } = next.selection.main
  expect(next.sliceDoc(from, to)).toBe(text)
  expect(move.to).toEqual({ from, to })
  const lines = next.doc.toString().split('\n')
  undo({ state: next, dispatch: (tr) => (next = tr.state) })
  expect(next.doc.toString()).toBe(state.doc.toString())
  return lines
}
// The goal after a line. `over` is for a pointer over that line, and not below it.
const gap = (state: EditorState, text: string, after: number, over = false, moved = true): Goal | null => {
  const rows = ownRows(state, moved ? spanOf(state, text) : { from: 0, to: 0 })
  const place = dropPlace(state, moved ? rows : { first: 0, last: -1 }, after, over, true)
  return place && { place }
}
const move = (lines: string[], text: string, after: number, over = false) => {
  const state = stateOf(lines)
  return put(state, text, gap(state, text, after, over))
}
const insert = (lines: string[], text: string, after: number, over = false) => {
  const state = stateOf(lines)
  return put(state, text, gap(state, text, after, over, false), false)
}
const join = (lines: string[], text: string, target: string, before: boolean, moved = true) => {
  const state = stateOf(lines)
  return put(state, text, { beside: spanOf(state, target), before }, moved)
}

const a = '![a](a.png)',
  b = '![b](b.png)',
  c = '![c](c.png)'

it('moves a picture between paragraphs and keeps one blank line around it', () => {
  const doc = ['One', '', a, '', 'Two', '', 'Three']
  expect(move(doc, a, 5)).toEqual(['One', '', 'Two', '', a, '', 'Three'])
  expect(move(doc, a, 0)).toEqual([a, '', 'One', '', 'Two', '', 'Three'])
  expect(move(doc, a, 7)).toEqual(['One', '', 'Two', '', 'Three', '', a])
})

it('ignores a drop at the same place', () => {
  const doc = ['One', '', a, '', 'Two']
  for (const after of [1, 2, 3, 4]) expect(move(doc, a, after)).toBeNull()
})

it('goes into a list item over its text, and between lists with its marks removed', () => {
  expect(move(['- one', '- two', '', a], a, 1, true)).toEqual(['- one', '  ' + a, '- two'])
  expect(move(['- [ ] task', '', a], a, 1, true)?.[1].trim()).toBe(a)
  expect(move(['- one', '  ' + a, '- two', '', 'Text'], a, 5)).toEqual(['- one', '- two', '', 'Text', '', a])
})

it('takes the mark of a list item along that has nothing else', () => {
  expect(move(['- one', '- ' + a, '- two', '', 'Text'], a, 5)).toEqual(['- one', '- two', '', 'Text', '', a])
  expect(move(['1. one', '2. ' + a, '3. two', '', 'Text'], a, 5)).toEqual([
    '1. one',
    '2. two',
    '',
    'Text',
    '',
    a,
  ])
  expect(join(['- one', '- ' + a, '- two', '', b], a, b, true)).toEqual(['- one', '- two', '', `${a} ${b}`])
  // With more in the item, its mark stays.
  expect(move(['- ' + a, '  more', '', 'Text'], a, 4)).toEqual(['- ', '  more', '', 'Text', '', a])
})

it('goes into and out of quotes and callouts', () => {
  const doc = ['> [!note] Title', '> Text', '', a]
  expect(move(doc, a, 2, true)).toEqual(['> [!note] Title', '> Text', '>', '> ' + a])
  expect(move(['> Text', '>', '> ' + a, '', 'After'], a, 5)).toEqual(['> Text', '', 'After', '', a])
  expect(join(['> Text', '>', '> ' + a, '', b], b, a, false)).toEqual(['> Text', '>', `> ${a} ${b}`])
})

it('never lands inside code or front matter', () => {
  const doc = ['---', 'a: 1', '---', 'Text', '', '```', 'x', 'y', '```', '', a]
  expect(move(doc, a, 1)?.slice(0, 6)).toEqual(['---', 'a: 1', '---', a, '', 'Text'])
  expect(move(doc, a, 6)?.slice(3, 9)).toEqual(['Text', '', a, '', '```', 'x'])
})

it('puts a picture beside another one, on its line', () => {
  const apart = ['One', '', a, '', b, '', 'Two']
  expect(join(apart, b, a, false)).toEqual(['One', '', `${a} ${b}`, '', 'Two'])
  expect(join(apart, b, a, true)).toEqual(['One', '', `${b} ${a}`, '', 'Two'])
  expect(join(['- one', '  ' + a, '', b], b, a, false)).toEqual(['- one', `  ${a} ${b}`])
  expect(join(['- ' + a, '- two', '', b], b, a, true)).toEqual([`- ${b} ${a}`, '- two'])
})

it('reorders a gallery', () => {
  const row = [`${a} ${b} ${c}`]
  expect(join(row, c, a, true)).toEqual([`${c} ${a} ${b}`])
  expect(join(row, a, c, false)).toEqual([`${b} ${c} ${a}`])
  expect(join(row, b, a, true)).toEqual([`${b} ${a} ${c}`])
  expect(join(row, a, b, true)).toBeNull()
  expect(join(row, b, a, false)).toBeNull()
  expect(join(row, b, b, false)).toBeNull()
})

it('moves a picture out of a gallery', () => {
  const doc = ['One', '', `${a} ${b} ${c}`, '', 'Two']
  expect(move(doc, b, 3)).toEqual(['One', '', `${a} ${c}`, '', b, '', 'Two'])
  expect(move(doc, b, 2)).toEqual(['One', '', b, '', `${a} ${c}`, '', 'Two'])
  expect(move(doc, c, 0)).toEqual([c, '', 'One', '', `${a} ${b}`, '', 'Two'])
  expect(move(['- one', `  ${a} ${b}`, '- two', '', 'Text'], a, 5)).toEqual([
    '- one',
    '  ' + b,
    '- two',
    '',
    'Text',
    '',
    a,
  ])
})

it('takes a picture out of a line of text', () => {
  expect(move([`See ${a} here`, '', 'Text'], a, 3)).toEqual(['See here', '', 'Text', '', a])
  expect(join([`See ${a} here`, '', b], a, b, false)).toEqual(['See here', '', `${b} ${a}`])
})

it('puts new pictures into a note', () => {
  const both = `${b} ${c}`
  expect(insert(['One', '', 'Two'], both, 1)).toEqual(['One', '', both, '', 'Two'])
  expect(insert(['One'], both, 1)).toEqual(['One', '', both])
  expect(insert([''], a, 0)?.[0]).toBe(a)
  expect(insert(['> Text'], a, 1, true)).toEqual(['> Text', '>', '> ' + a])
  expect(insert(['- one', '- two'], both, 1, true)).toEqual(['- one', '  ' + both, '- two'])
  expect(join(['One', '', a], both, a, false, false)).toEqual(['One', '', `${a} ${both}`])
  expect(join(['One', '', a], both, a, true, false)).toEqual(['One', '', `${both} ${a}`])
})

it('knows which blank lines come and go with a move', () => {
  const room = (lines: string[], text: string, after: number, over = false) => {
    const state = stateOf(lines)
    const goal = gap(state, text, after, over)
    if (!goal || !('place' in goal)) return null
    const source = spanOf(state, text)
    const done = putMedia(state, { text, source }, goal, 'move.drop')!
    return spacing(state, done, goal.place, ownRows(state, source))
  }
  const doc = ['One', '', a, '', 'Two', 'Three']
  expect(room(doc, a, 6)).toEqual({ above: 1, below: 0, gone: [3, 4] })
  // Between two rows of a paragraph.
  expect(room(doc, a, 5)).toEqual({ above: 0, below: 0, gone: [3, 4] })
  expect(room(doc, a, 0)).toEqual({ above: 0, below: 1, gone: [3, 4] })
  const row = ['One', '', `${a} ${b}`, '', 'Two']
  expect(room(row, b, 3)).toEqual({ above: 1, below: 0, gone: [] })
  expect(room(['- one', '- two', '', a], a, 1, true)).toEqual({ above: 0, below: 0, gone: [4, 3] })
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

it('finds the goal of a picture again that arrives after other edits', () => {
  const state = stateOf(['> Quote', '', a, '', 'End'])
  const beside: Goal = { beside: spanOf(state, a), before: false }
  const later = stateOf(['New', '', '> Quote', '', a, '', 'End'])
  expect(put(later, b, goalAfter(later, beside, spanOf(later, a).from), false)).toEqual([
    'New',
    '',
    '> Quote',
    '',
    `${a} ${b}`,
    '',
    'End',
  ])
  // The picture is gone meanwhile.
  const without = stateOf(['> Quote', '', 'End'])
  expect(put(without, b, goalAfter(without, beside, spanOf(without, 'End').to), false)).toEqual([
    '> Quote',
    '',
    'End',
    '',
    b,
  ])
  const inside = gap(state, b, 1, true, false)!
  const quote = stateOf(['> Longer quote', '', a])
  const end = spanOf(quote, '> Longer quote').to
  expect(put(quote, b, goalAfter(quote, inside, end), false)).toEqual([
    '> Longer quote',
    '>',
    `> ${b}`,
    '',
    a,
  ])
})
