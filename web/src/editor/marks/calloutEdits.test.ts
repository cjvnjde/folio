import { undo } from '@codemirror/commands'
import { deleteMarkupBackward } from '@codemirror/lang-markdown'
import type { EditorState, StateCommand } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { calloutAt, setCalloutType, type CalloutType } from './callouts'
import { continueMarkdown } from '../typing/enter'
import { formatSelection } from '../typing/format'
import { lineHint } from '../preview/hints'
import { apply, backspace, del, editorState as editor, show, type } from '../testing/testState'

const run = (state: EditorState, command: StateCommand) => {
  const done = command({ state, dispatch: (tr) => (state = tr.state) })
  return done ? state : null
}
const enter = (state: EditorState) => run(state, continueMarkdown)!
// The key goes to the Markdown command first, as in the editor.
const back = (state: EditorState) => run(state, deleteMarkupBackward) ?? backspace(state)
const undone = (state: EditorState) => show(run(state, undo)!)
const write = (state: EditorState, text: string) =>
  Array.from(text).reduce((now, key) => type(now, key), state)

describe('the title of a callout', () => {
  it('gets a space after the marker, and leaves it bare without a title', () => {
    let state = write(editor('> [!NOTE]‸\n> '), 'My *box*')
    expect(show(state)).toBe('> [!NOTE] My \\*box\\*‸\n> ')
    state = editor('> [!NOTE] A‸\n> text')
    expect(show(back(state))).toBe('> [!NOTE]‸\n> text')
    expect(show(type(editor('> [!NOTE] ‸All of it‸\n> text'), '', 'delete.selection'))).toBe(
      '> [!NOTE]‸\n> text',
    )
    expect(show(type(editor('> [!NOTE]‸'), ' '))).toBe('> [!NOTE]‸')
  })
  it('stays as it is when something else in the note changes', () => {
    const state = editor('---\na: 1\n---\n\n> [!NOTE] ‸\n> body')
    const changed = apply(state, { changes: { from: 7, to: 8, insert: '2' }, userEvent: 'input.properties' })
    expect(show(changed)).toBe('---\na: 2\n---\n\n> [!NOTE] ‸\n> body')
  })
  it('can start with a footnote', () => {
    expect(show(type(editor('> [!NOTE]‸'), '[^1]', 'input.insert'))).toBe('> [!NOTE] [^1]‸')
  })
  it('takes text in front of the hidden marker', () => {
    expect(show(type(editor('‸> [!NOTE] old\n> text'), 'My '))).toBe('> [!NOTE] My ‸old\n> text')
  })
  it('is one line, also for text that is pasted', () => {
    expect(show(type(editor('> [!NOTE]‸\n> text'), 'one\n\ntwo\n', 'input.paste'))).toBe(
      '> [!NOTE] one two‸\n> text',
    )
  })
  it('leaves callouts alone that are edited elsewhere, or have an unusual look', () => {
    expect(show(type(editor('> [!recipe]   Soup\n> hot‸'), '!'))).toBe('> [!recipe]   Soup\n> hot!‸')
    expect(show(type(editor('>[!note]Soup‸'), 's'))).toBe('>[!note] Soups‸')
  })
  it('stays as it is with a block type for its line', () => {
    const state = editor('> [!NOTE] Title‸\n> text')
    expect(show(apply(state, formatSelection(state, 'h2')))).toBe('> [!NOTE] Title‸\n> text')
    const all = editor('‸> [!NOTE] Title\n> text‸')
    expect(apply(all, formatSelection(all, 'text')).doc.toString()).toBe('Title\ntext')
    const mixed = editor('‸> [!NOTE] Title\n> text\n\nmore‸')
    expect(apply(mixed, formatSelection(mixed, 'quote')).doc.toString()).toBe(
      '> [!NOTE] Title\n> text\n> \n> more',
    )
  })
})

describe('Enter in the title of a callout', () => {
  it('goes to the text', () => {
    expect(show(enter(editor('> [!NOTE]‸\n> ')))).toBe('> [!NOTE]\n> ‸')
    expect(show(enter(editor('> [!NOTE] Title‸\n> text')))).toBe('> [!NOTE] Title\n> ‸text')
    expect(show(enter(editor('> [!NOTE] Title‸\n> - item')))).toBe('> [!NOTE] Title\n> - ‸item')
  })
  it('starts the text when there is none', () => {
    expect(show(enter(editor('> [!NOTE]‸\n\nafter')))).toBe('> [!NOTE]\n> ‸\n\nafter')
    expect(show(enter(editor('- > [!NOTE] Title‸')))).toBe('- > [!NOTE] Title\n  > ‸')
    expect(show(enter(editor('- item\n\n  > [!NOTE] Title‸')))).toBe('- item\n\n  > [!NOTE] Title\n  > ‸')
    expect(show(enter(editor('> > [!NOTE] Title‸')))).toBe('> > [!NOTE] Title\n> > ‸')
  })
  it('takes along what follows the caret, in one step', () => {
    const state = enter(editor('> [!NOTE] One‸ two\n> text'))
    expect(show(state)).toBe('> [!NOTE] One\n> ‸two\n> text')
    expect(undone(state)).toBe('> [!NOTE] One‸ two\n> text')
    expect(show(enter(editor('> [!NOTE] ‸One‸ two')))).toBe('> [!NOTE]\n> ‸two')
    expect(show(enter(editor('> [!NOTE] **One‸**\n> text')))).toBe('> [!NOTE] **One**\n> ‸text')
  })
  it('adds a line above at the start of a title', () => {
    expect(show(enter(editor('> [!NOTE] ‸Title\n> text')))).toBe('\n> [!NOTE] ‸Title\n> text')
  })
  it('ends the callout on its last line', () => {
    expect(show(enter(enter(editor('> [!NOTE]\n> text‸'))))).toBe('> [!NOTE]\n> text\n‸')
  })
  it('stays a plain line break in Source', () => {
    const state = editor('> [!NOTE]‸\n> text', { source: true })
    expect(show(enter(state))).toBe('> [!NOTE]\n> ‸\n> text')
    expect(show(type(state, 'x'))).toBe('> [!NOTE]x‸\n> text')
  })
})

describe('Backspace in a callout', () => {
  it('takes the frame away at the start of the title', () => {
    const state = back(editor('a\n\n> [!NOTE]‸\n> one\n>\n> - two\n\nb'))
    expect(show(state)).toBe('a\n\n‸one\n\n- two\n\nb')
    expect(undone(state)).toBe('a\n\n> [!NOTE]‸\n> one\n>\n> - two\n\nb')
    expect(show(back(editor('> [!NOTE] ‸Title\n> text')))).toBe('‸Title\ntext')
    expect(show(back(editor('> [!NOTE]‸\n> ')))).toBe('‸')
    expect(show(back(editor('> [!NOTE]‸')))).toBe('‸')
  })
  it('leaves the list or the quote around it', () => {
    expect(show(back(editor('- > [!NOTE]‸\n  > one\n  > two')))).toBe('- ‸one\n  two')
    expect(show(back(editor('> > [!NOTE] ‸Title\n> > text\n> after')))).toBe('> ‸Title\n> text\n> after')
  })
  it('goes from the text to the title, and takes an empty line along', () => {
    expect(show(back(editor('> [!NOTE] Title\n> ‸text')))).toBe('> [!NOTE] Title‸\n> text')
    expect(show(back(editor('> [!NOTE]\n> ‸\n\nafter')))).toBe('> [!NOTE]‸\n\nafter')
  })
  it('deletes a word of the title, but not the marker before it', () => {
    const state = editor('> [!NOTE] Title‸')
    const changes = { from: 0, to: state.doc.length }
    expect(show(apply(state, { changes, userEvent: 'delete.backward' }))).toBe('> [!NOTE]‸')
  })
  it('has no part in Delete at the end of the title', () => {
    expect(show(del(editor('> [!NOTE]‸\n> text')))).toBe('> [!NOTE]‸\n> text')
    expect(show(del(editor('> [!NOTE] Title‸\n\nafter')))).toBe('> [!NOTE] Title‸\n\nafter')
    expect(show(del(editor('> [!NOTE] T‸o\n> text')))).toBe('> [!NOTE] T‸\n> text')
  })
})

describe('the type of a callout', () => {
  const change = (text: string, to: CalloutType) => {
    const state = editor(text)
    const spec = setCalloutType(calloutAt(state, state.selection.main.head)!, to)
    return spec && apply(state, spec)
  }
  it('changes without its title and text', () => {
    const state = change('> [!recipe]  Soup\n> ‸hot', 'warning')!
    expect(show(state)).toBe('> [!WARNING]  Soup\n> ‸hot')
    expect(undone(state)).toBe('> [!recipe]  Soup\n> ‸hot')
    expect(show(change('> [!NOTE]‸', 'error')!)).toBe('> [!ERROR]‸')
    expect(change('> [!Tip]‸', 'tip')).toBeNull()
  })
  it('is read from the innermost quote', () => {
    const name = (text: string) => {
      const state = editor(text)
      return calloutAt(state, state.selection.main.head)?.name
    }
    expect(name('> [!TIP]\n> - item\n>   ‸more')).toBe('TIP')
    expect(name('> [!TIP]\n>\n> > ‸quote')).toBeUndefined()
    expect(name('> text\n> [!TIP]‸')).toBeUndefined()
    expect(name('>     [!TIP]‸')).toBeUndefined()
  })
})

it('only offers a hint on an empty line of a plain quote', () => {
  expect(lineHint(editor('> ‸'))?.text).toBe('Quote')
  expect(lineHint(editor('> [!NOTE]\n> ‸'))).toBeNull()
})
