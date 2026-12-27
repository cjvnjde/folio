import { undo } from '@codemirror/commands'
import type { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { setOpen, shownSections } from '../folding/folds'
import { draggedRows, dropPlace, moveRows, selectedRows, stepPlace, type Place } from './moveBlocks'
import { editorState, show } from '../testing/testState'

const note = (...lines: string[]) => lines.join('\n')
const open = (state: EditorState) =>
  shownSections(state).reduce(
    (next, { section }) => next.update({ effects: setOpen.of({ line: section.line, open: true }) }).state,
    state,
  )
function go(state: EditorState, place: Place | null) {
  if (!place) return null
  const { specs } = moveRows(state, selectedRows(state)!, place, 'move.drop')
  const next = state.update(...specs).state
  // One step takes all of it back.
  let back = next
  undo({ state: next, dispatch: (tr) => (back = tr.state) })
  expect(show(back)).toBe(show(state))
  return show(next)
}
// Drops the selected blocks on the lower half of the line with this text, or on its upper one.
function drop(marked: string, on: string, upper = false) {
  const state = open(editorState(marked))
  const line = state.doc.lineAt(state.doc.toString().indexOf(on)).number
  return go(state, dropPlace(state, selectedRows(state)!, upper ? line - 1 : line, !upper))
}
const step = (marked: string, down: boolean, closed = false) => {
  const state = closed ? editorState(marked) : open(editorState(marked))
  return go(state, stepPlace(state, selectedRows(state)!, down))
}
const down = (marked: string) => step(marked, true)
const up = (marked: string) => step(marked, false)

const table = note('| a |', '| - |', '| b |')
const details = (body: string, title = 'Title') =>
  note(`<details><summary>${title}</summary>`, '', body, '', '</details>')

describe('what a selection moves', () => {
  const rows = (marked: string) => {
    const state = editorState(marked)
    const found = selectedRows(state)
    return found && state.sliceDoc(state.doc.line(found.first).from, state.doc.line(found.last).to)
  }

  it('is whole blocks, without the empty lines around them', () => {
    expect(rows(note('One', '‸', table, '', 'T‸wo'))).toBe(note(table, '', 'Two'))
    expect(rows(note('a', 'b‸', 'c'))).toBe('b')
    expect(rows(note('```', 'x‸', 'y', '```'))).toBe(note('```', 'x', 'y', '```'))
    expect(rows(note('One', '‸', '‸', 'Two'))).toBeNull()
  })

  it('takes along what belongs to a title or to an item', () => {
    expect(rows(note('> [!NOTE] T‸', '> text'))).toBe(note('> [!NOTE] T', '> text'))
    expect(rows(note('> [!NOTE] T', '> text‸'))).toBe('> text')
    expect(rows(note('- a‸', '  - b', '- c'))).toBe(note('- a', '  - b'))
    expect(rows(note('- a', '  - ‸b', '- c‸', '- d'))).toBe(note('  - b', '- c'))
    expect(rows(note('One‸', '', '> a', '> ‸b', '> c'))).toBe(note('One', '', '> a', '> b', '> c').slice(0))
    expect(rows(note('<!-- folio:table costs -->', '| a |', '| - |', '| b‸ |'))).toContain('folio:table')
    const closed = details('text')
    expect(rows(closed.replace('Title', 'Ti‸tle'))).toBe(closed)
  })

  it('takes all lines of a footnote, and never cuts one in two', () => {
    const footnote = note('[^1]: One', '', '    more')
    expect(rows(note('[^1]: One‸', '', '    more', '', 'end'))).toBe(footnote)
    expect(rows(note('[^1]: One', '', '    mo‸re', '', 'end'))).toBe(footnote)
    expect(rows(note('[^1]: One‸', '[^2]: Two'))).toBe('[^1]: One')
    expect(up(note(footnote, '', 'end‸'))).toBe(note('end‸', '', footnote))
  })

  it('leaves the properties at the top', () => {
    expect(rows(note('‸---', 'a: 1', '---', '', 'One‸'))).toBe('One')
  })

  it('takes a collapsed heading with its text', () => {
    let state = editorState(note('# One‸', '', 'a', '', '# Two'))
    state = state.update({ effects: setOpen.of({ line: 0, open: false }) }).state
    expect(selectedRows(state)).toEqual({ first: 1, last: 3 })
  })

  it('leaves a part of one block to the browser', () => {
    const drags = (marked: string) => !!draggedRows(editorState(marked))
    expect(drags('Some ‸words‸ here')).toBe(false)
    expect(drags('‸Some words‸')).toBe(true)
    expect(drags('- [ ] ‸Some words‸')).toBe(true)
    expect(drags(note('so‸me', 'ro‸ws'))).toBe(false)
    expect(drags(note('so‸me', '', 'blo‸cks'))).toBe(true)
    expect(drags(note('```', '‸x', 'y‸', '```'))).toBe(false)
    expect(drags(note('‸```', 'x', 'y', '```‸'))).toBe(true)
    expect(drags(note('| a |', '| - |', '| ‸b‸ |'))).toBe(false)
    expect(drags(note('One', '‸', '‸', 'Two'))).toBe(false)
  })
})

describe('dropping blocks', () => {
  it('moves a table into a collapsible block and out of it', () => {
    const into = note('‸' + table + '‸', '', details('text'), '', 'End')
    const inside = note(details(note('text', '', '‸' + table + '‸')), '', 'End')
    expect(drop(into, 'text')).toBe(inside)
    expect(drop(into, 'Title')).toBe(note(details(note('‸' + table + '‸', '', 'text')), '', 'End'))
    expect(drop(inside, 'End', true)).toBe(note(details('text'), '', '‸' + table + '‸', '', 'End'))
    expect(drop(inside, '<details>', true)).toBe(note('‸' + table + '‸', '', details('text'), '', 'End'))
    expect(drop(note('‸a‸', '', details('')), 'Title')).toBe(details('‸a‸'))
  })

  it('goes below a collapsible block that is closed', () => {
    const state = editorState(note('‸a‸', '', details('text')))
    expect(go(state, dropPlace(state, { first: 1, last: 1 }, 3, true))).toBe(note(details('text'), '', '‸a‸'))
  })

  it('takes only the code along that is short, and goes past it as a whole', () => {
    const code = note('```', ...Array.from({ length: 30 }, (_, i) => `line ${i}`), '```')
    expect(step(note('‸a‸', '', code, '', 'End'), true, true)).toBe(note(code, '', '‸a‸', '', 'End'))
    expect(step(note('Start', '', '‸' + code + '‸', '', 'End'), true, true)).toBe(
      note('Start', '', 'End', '', '‸' + code + '‸'),
    )
  })

  it('moves blocks into a callout and out of it', () => {
    const callout = note('> [!NOTE] T', '> text')
    expect(drop(note('‸a‸', '', callout, '', 'End'), '> text')).toBe(note(callout, '>', '> ‸a‸', '', 'End'))
    expect(drop(note('‸' + table + '‸', '', callout), '[!NOTE]')).toBe(
      note('> [!NOTE] T', '>', '> ‸| a |', '> | - |', '> | b |‸', '>', '> text'),
    )
    expect(drop(note(callout, '>', '> ‸- a', '>   - b‸', '', 'End'), 'End')).toBe(
      note(callout, '', 'End', '', '‸- a', '  - b‸'),
    )
    expect(drop(note(callout, '>', '> ‸a‸', '', 'End'), 'End', true)).toBe(
      note(callout, '', '‸a‸', '', 'End'),
    )
    expect(drop(note('‸a‸', '', '> [!NOTE] T'), '[!NOTE]')).toBe(note('> [!NOTE] T', '> ‸a‸'))
  })

  it('keeps blocks out of callouts and lists that are not drawn there', () => {
    const diagram = note('```mermaid', 'flowchart LR', '```')
    const callout = note('> [!NOTE] T', '> one', '>', '> two', '> three')
    expect(drop(note('‸' + diagram + '‸', '', callout), 'three')).toBe(note(callout, '', '‸' + diagram + '‸'))
    expect(drop(note('One', '', callout, '', '‸' + diagram + '‸'), '[!NOTE]')).toBe(
      note('One', '', '‸' + diagram + '‸', '', callout),
    )
    expect(drop(note('‸$$', 'x', '$$‸', '', '- a', '- b'), '- b')).toBe(
      note('- a', '- b', '', '‸$$', 'x', '$$‸'),
    )
    expect(drop(note('‸' + diagram + '‸', '', details('text')), 'text')).toBe(
      details(note('text', '', '‸' + diagram + '‸')),
    )
  })

  it('never lands inside another block', () => {
    const code = note('```', 'x', 'y', 'z', '```')
    expect(drop(note(code, '', '‸a‸'), 'x')).toBe(note('‸a‸', '', code))
    expect(drop(note('One', '', code, '', '‸a‸'), 'x')).toBe(note('One', '', '‸a‸', '', code))
    expect(drop(note('---', 'a: 1', '---', 'One', '', '‸b‸'), 'a: 1')).toBe(
      note('---', 'a: 1', '---', '‸b‸', '', 'One'),
    )
    const named = note('<!-- folio:table costs -->', table)
    expect(drop(note(named, '', '‸a‸'), 'folio:table')).toBe(note('‸a‸', '', named))
  })

  it('moves items within lists, at the closest level', () => {
    expect(drop(note('- ‸a‸', '- b', '- c'), '- b')).toBe(note('- b', '- ‸a‸', '- c'))
    expect(drop(note('- ‸a‸', '- b', '  - c', '- d'), '- c')).toBe(note('- b', '  - c', '- ‸a‸', '- d'))
    expect(drop(note('- ‸a‸', '- b', '  - c', '- d'), '- b')).toBe(note('- b', '  - ‸a‸', '  - c', '- d'))
    expect(drop(note('- a', '  - ‸b‸', '- c', '  - d'), '- d')).toBe(note('- a', '- c', '  - d', '  - ‸b‸'))
    expect(drop(note('- [ ] ‸a‸', '- [x] b', '', 'End'), 'End')).toBe(
      note('- [x] b', '', 'End', '', '- [ ] ‸a‸'),
    )
    expect(drop(note('- a', '', '- b', '', '- ‸c‸'), '- a')).toBe(note('- a', '', '- ‸c‸', '', '- b'))
  })

  it('counts numbered lists anew', () => {
    expect(drop(note('1. ‸a‸', '2. b', '3. c'), '3. c')).toBe(note('1. b', '2. c', '3. ‸a‸'))
    expect(drop(note('4. a', '5. b', '6. ‸c‸'), '4. a', true)).toBe(note('4. ‸c‸', '5. a', '6. b'))
    expect(drop(note('1. a', '2. ‸b‸', '3. c', '', 'End'), 'End')).toBe(
      note('1. a', '2. c', '', 'End', '', '1. ‸b‸'),
    )
    expect(drop(note('1. ‸a‸', '1. b', '1. c'), '1. c')).toBe(note('1. b', '1. c', '1. ‸a‸'))
  })

  it('puts other blocks into the item above them', () => {
    expect(drop(note('- a', '- b', '', '‸' + table + '‸'), '- a')).toBe(
      note('- a', '', '  ‸| a |', '  | - |', '  | b |‸', '', '- b'),
    )
    expect(drop(note('- a', '- b', '', '‸![a](a.png)‸'), '- a')).toBe(note('- a', '  ‸![a](a.png)‸', '- b'))
    expect(drop(note('- a', '  ‸![a](a.png)‸', '- b', '', 'End'), 'End')).toBe(
      note('- a', '- b', '', 'End', '', '‸![a](a.png)‸'),
    )
  })

  it('moves the rows of a paragraph', () => {
    expect(drop(note('‸a‸', 'b', 'c'), 'b')).toBe(note('b', '‸a‸', 'c'))
    expect(drop(note('a', 'b', '', '‸c‸'), 'a')).toBe(note('a', '‸c‸', 'b'))
    expect(drop(note('a', '‸b‸', 'c', '', 'd'), 'd')).toBe(note('a', 'c', '', 'd', '', '‸b‸'))
  })

  it('leaves a blank line where the rest would join', () => {
    expect(drop(note('a', '‸# H‸', 'b', '', 'End'), 'End')).toBe(note('a', '', 'b', '', 'End', '', '‸# H‸'))
  })

  it('does nothing where the blocks are', () => {
    const text = note('One', '', '‸' + table + '‸', '', 'Two')
    expect(drop(text, 'One')).toBeNull()
    expect(drop(text, '| - |')).toBeNull()
    expect(drop(text, 'Two', true)).toBeNull()
    expect(drop(note('- a', '- ‸b‸', '- c'), '- a')).toBeNull()
  })

  it('moves several blocks at once and keeps the selection', () => {
    expect(drop(note('One', '‸', table, '', '# H', '‸', 'Two'), 'Two')).toBe(
      note('One', '', 'Two', '', '‸' + table, '', '# H‸'),
    )
  })

  it('keeps a collapsible block open', () => {
    const state = open(editorState(note('‸' + details('text') + '‸', '', 'End')))
    const { specs } = moveRows(state, selectedRows(state)!, { after: 7, prefix: '' }, 'move.drop')
    const next = state.update(...specs).state
    expect(next.doc.toString()).toBe(note('End', '', details('text')))
    expect(shownSections(next).map(({ open }) => open)).toEqual([true])
  })
})

describe('the end of the note', () => {
  it('stays as it is: a line break ends the note or none does', () => {
    expect(up(note('One', '', 'Two', '', '‸Three'))).toBe(note('One', '', '‸Three', '', 'Two'))
    expect(up(note('One', '', 'Two', '', '‸Three', ''))).toBe(note('One', '', '‸Three', '', 'Two', ''))
    expect(down(note('One', '', '‸Two', '', 'Three', ''))).toBe(note('One', '', 'Three', '', '‸Two', ''))
    expect(up(note('- a', '- b', '- ‸c', ''))).toBe(note('- a', '- ‸c', '- b', ''))
    expect(up(note('> a', '>', '> ‸b', ''))).toBe(note('> ‸b', '>', '> a', ''))
    expect(drop(note('One', '', table, '', '‸Two‸', ''), 'One', true)).toBe(
      note('‸Two‸', '', 'One', '', table, ''),
    )
  })

  it('has a block that is dropped on its empty last line before the line break', () => {
    const state = open(editorState(note('‸One‸', '', 'Two', '', 'Three', '')))
    const last = state.doc.lines
    expect(go(state, dropPlace(state, selectedRows(state)!, last, true))).toBe(
      note('Two', '', 'Three', '', '‸One‸', ''),
    )
    expect(go(state, dropPlace(state, selectedRows(state)!, last - 1, true))).toBe(
      note('Two', '', 'Three', '', '‸One‸', ''),
    )
  })
})

describe('moving with the keys', () => {
  it('passes one block after the other', () => {
    expect(down(note('‸a', '', table, '', 'b'))).toBe(note(table, '', '‸a', '', 'b'))
    expect(up(note('a', '', table, '', '‸b'))).toBe(note('a', '', '‸b', '', table))
    expect(up('‸a')).toBeNull()
    expect(down(note('‸a', ''))).toBeNull()
  })

  it('goes into a collapsible block and out of it', () => {
    const steps = [
      note('a‸', '', details('text'), '', 'End'),
      note(details(note('a‸', '', 'text')), '', 'End'),
      note(details(note('text', '', 'a‸')), '', 'End'),
      note(details('text'), '', 'a‸', '', 'End'),
    ]
    for (let i = 1; i < steps.length; i++) {
      expect(down(steps[i - 1])).toBe(steps[i])
      expect(up(steps[i])).toBe(steps[i - 1])
    }
    expect(step(steps[0], true, true)).toBe(steps[3])
    expect(step(steps[3], false, true)).toBe(steps[0])
  })

  it('goes into a callout and out of it', () => {
    const steps = [
      note('a‸', '', '> [!NOTE] T', '> text', '', 'End'),
      note('> [!NOTE] T', '> a‸', '> text', '', 'End'),
      note('> [!NOTE] T', '> text', '> a‸', '', 'End'),
      note('> [!NOTE] T', '> text', '', 'a‸', '', 'End'),
    ]
    for (let i = 1; i < steps.length; i++) expect(down(steps[i - 1])).toBe(steps[i])
    expect(up(steps[3])).toBe(note('> [!NOTE] T', '> text', '>', '> a‸', '', 'End'))
    expect(up(steps[2])).toBe(steps[1])
    expect(up(steps[1])).toBe(steps[0])
  })

  it('stays below the title of a callout', () => {
    const callout = note('> [!NOTE] T', '> a', '>')
    expect(up(note(callout, '> b‸'))).toBe(note('> [!NOTE] T', '> b‸', '> a'))
    expect(up(note(callout, '> - b‸', '> - c'))).toBe(note('> [!NOTE] T', '> - b‸', '>', '> a', '>', '> - c'))
    expect(up(note(callout, '> | b‸ |', '> | - |'))).toBe(
      note('> [!NOTE] T', '>', '> | b‸ |', '> | - |', '>', '> a'),
    )
  })

  it('moves items with what is below them', () => {
    expect(down(note('- a‸', '  - b', '- c'))).toBe(note('- c', '- a‸', '  - b'))
    expect(up(note('- a', '  - b', '- c‸'))).toBe(note('- c‸', '- a', '  - b'))
    expect(down(note('- a', '  - b‸', '- c'))).toBe(note('- a', '- b‸', '- c'))
    expect(up(note('- a', '  - b‸', '- c'))).toBe(note('- b‸', '- a', '- c'))
    expect(down(note('1. a‸', '2. b', '', 'End'))).toBe(note('1. b', '2. a‸', '', 'End'))
    expect(down(note('- a', '- b‸', '', 'End'))).toBe(note('- a', '', 'End', '', '- b‸'))
  })

  it('keeps the items of a quote apart from the text below them', () => {
    const list = note('> [!NOTE] T', '> - x', '> - y‸', '>', '> b')
    const moved = note('> [!NOTE] T', '> - y‸', '> - x', '>', '> b')
    expect(up(list)).toBe(moved)
    expect(down(moved)).toBe(list)
    expect(drop(list.replace('- y‸', '- ‸y‸'), '- x', true)).toBe(moved.replace('- y‸', '- ‸y‸'))
    expect(down(note('> - x', '>   - y‸', '>', '> b'))).toBe(note('> - x', '> - y‸', '>', '> b'))
    expect(down(note('> > a‸', '>', '> b'))).toBe(note('> b', '>', '> > a‸'))
  })

  // Only "1." goes on as a list there.
  it('keeps a numbered list right below a paragraph', () => {
    expect(up(note('One', '1. a', '2. b‸', '3. c'))).toBe(note('One', '1. b‸', '2. a', '3. c'))
    expect(down(note('One', '1. a‸', '2. b', '3. c'))).toBe(note('One', '1. b', '2. a‸', '3. c'))
    expect(up(note('One', '1. a‸', '2. b'))).toBe(note('1. a‸', '', 'One', '1. b'))
    expect(up(note('- One', '  1. a', '  2. b‸'))).toBe(note('- One', '  1. b‸', '  2. a'))
    expect(drop(note('One', '- a', '', '1. b', '2. ‸c‸'), 'One')).toBe(
      note('One', '1. ‸c‸', '- a', '', '1. b'),
    )
  })

  it('keeps items with other blocks out of a list', () => {
    const html = '<div>x</div>'
    expect(up(note('- a', '- ‸b', '', html + '‸'))).toBe(note('- ‸b', '', html + '‸', '', '- a'))
    expect(down(note('| a |', '| - |', '', '‸' + table, '', '- a‸', '- b', '', 'End'))).toBe(
      note('| a |', '| - |', '', '- b', '', '‸' + table, '', '- a‸', '', 'End'),
    )
  })

  it('passes a list as a whole with other blocks', () => {
    expect(down(note('a‸', '', '- b', '- c', '', 'End'))).toBe(note('- b', '- c', '', 'a‸', '', 'End'))
    expect(up(note('- b', '- c', '', 'a‸'))).toBe(note('a‸', '', '- b', '- c'))
  })
})
