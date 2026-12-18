import { describe, expect, it } from 'vitest'
import { EditorState, Transaction } from '@codemirror/state'
import { history, isolateHistory, undo } from '@codemirror/commands'
import { BufferText, Snapshots, buffer, changesBetween, exact, selection } from './buffer'

function editor(text: string) {
  return EditorState.create({
    doc: text,
    extensions: [buffer.init(() => new BufferText(text)), history()],
  })
}

describe('Markdown file coordinates', () => {
  it('selects emoji across a CRLF and leaves mixed endings, trailing spaces and absent final newline intact', () => {
    const text = 'one  \r\n😀\r\ntwo\nthree\rfour'
    let state = editor(text)
    state = state.update({ selection: { anchor: 6, head: 12 } }).state
    expect(selection(state)).toEqual({ from: 7, to: 14, quote: '😀\r\ntwo' })
    state = state.update(state.replaceSelection('new\nlines')).state
    expect(state.field(buffer).text).toBe('one  \r\nnew\r\nlines\nthree\rfour')
  })

  it('maps the caret through a remote revision without adding a remote undo step', () => {
    let state = editor('one\r\nthree')
    state = state.update({ changes: { from: 4, insert: 'two\n' }, selection: { anchor: 8 } }).state
    const remote = 'zero\r\none\r\ntwo\r\nthree'
    state = state.update({
      changes: changesBetween(state.field(buffer).text, remote),
      effects: exact.of(new BufferText(remote)),
      annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
    }).state
    expect(state.selection.main.head).toBe(13)
    undo({
      state,
      dispatch: (tr) => {
        state = tr.state
      },
    })
    expect(state.field(buffer).text).toBe('zero\r\none\r\nthree')
  })
})

describe('selection edits', () => {
  it('tracks the intended repeated phrase through local typing and undoes multiple patches together', () => {
    const snapshots = new Snapshots()
    let state = editor('same\r\nsame\r\nlast')
    const base = snapshots.capture(state.field(buffer))
    const typing = state.update({ changes: { from: 0, insert: '😀\n' } })
    snapshots.update(typing.changes, false)
    state = typing.state
    const edit = snapshots.prepare(
      base,
      [
        { from: 6, to: 10, quote: 'same', replacement: 'second' },
        { from: 12, to: 16, quote: 'last', replacement: 'third' },
      ],
      state.field(buffer),
    )!
    expect(edit.mapped[0].from).toBe(10)
    state = state.update({
      changes: edit.edits,
      effects: exact.of(edit.source),
      annotations: isolateHistory.of('full'),
    }).state
    expect(state.doc.toString()).toBe('😀\nsame\nsecond\nthird')
    undo({
      state,
      dispatch: (tr) => {
        state = tr.state
      },
    })
    expect(state.field(buffer).text).toBe('😀\r\n' + base)
  })

  it('does not redirect a late result to an identical surviving quote', () => {
    const snapshots = new Snapshots(),
      state = editor('review review')
    const base = snapshots.capture(state.field(buffer))
    const typing = state.update({ changes: { from: 0, to: 7 } })
    snapshots.update(typing.changes, false)
    const target = [{ from: 0, to: 6, quote: 'review', replacement: 'approved' }]
    expect(snapshots.prepare(base, target, typing.state.field(buffer))).toBeNull()
    expect(new Snapshots().prepare(base, target, typing.state.field(buffer))).toBeNull()
  })

  it('rejects invalid UTF-16, line-ending splits and overlapping edits before changing anything', () => {
    const snapshots = new Snapshots(),
      value = new BufferText('😀\r\ntext')
    for (const offset of [1, 3]) {
      expect(
        snapshots.prepare(
          value.text,
          [{ from: offset, to: offset, quote: '', replacement: 'x' }],
          value,
        ),
      ).toBeNull()
    }
    expect(
      snapshots.prepare(value.text, [{ from: 4, to: 8, quote: 'text', replacement: '\uDFFF' }], value),
    ).toBeNull()
    expect(
      snapshots.prepare(
        value.text,
        [
          { from: 4, to: 8, quote: 'text', replacement: 'body' },
          { from: 6, to: 8, quote: 'xt', replacement: 'st' },
        ],
        value,
      ),
    ).toBeNull()
  })
})
