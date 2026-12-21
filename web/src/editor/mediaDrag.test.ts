import { EditorState } from '@codemirror/state'
import { expect, it } from 'vitest'
import { markdownSupport } from './markdown'
import { moveMedia } from './mediaDrag'

// Moves the media on line `source` after line `after` and returns the text.
function move(lines: string[], source: number, after: number) {
  const state = EditorState.create({ doc: lines.join('\n'), extensions: markdownSupport })
  const spec = moveMedia(state, source, after)
  if (!spec) return null
  const next = state.update(spec).state
  const { from, to } = next.selection.main
  expect(next.sliceDoc(from, to)).toBe(lines[source - 1].trim())
  return next.doc.toString().split('\n')
}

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
