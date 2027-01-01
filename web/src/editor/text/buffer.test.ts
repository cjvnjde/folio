import { describe, expect, it } from 'vitest'
import { EditorState, Transaction } from '@codemirror/state'
import { history, isolateHistory, redo, undo } from '@codemirror/commands'
import { BufferText, Snapshots, buffer, changesBetween, exact, selection } from './buffer'

function editor(text: string) {
  return EditorState.create({
    doc: text,
    extensions: [buffer.init(() => new BufferText(text)), history()],
  })
}

describe('Markdown file coordinates', () => {
  it('restores exact mixed line endings through a remote insertion, undo and redo', () => {
    const text = 'One  \r\nTwo 😀\nThree\rFour \r\n'
    let state = editor(text)
    state = state.update({ changes: { from: 0, to: state.doc.length, insert: 'replacement\nline' } }).state
    const remote = 'remote\n' + state.field(buffer).text
    state = state.update({
      changes: { from: 0, insert: 'remote\n' },
      effects: exact.of(new BufferText(remote)),
      annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
    }).state
    const dispatch = (tr: Transaction) => {
      state = tr.state
    }
    undo({ state, dispatch })
    expect(state.field(buffer).text).toBe('remote\n' + text)
    redo({ state, dispatch })
    expect(state.field(buffer).text).toBe(remote)
  })

  it('takes a text that someone else knows only if the editor has it too', () => {
    const text = 'a\r\nb\r\n'
    const known = editor(text).update({
      changes: { from: 2, insert: 'x' },
      effects: exact.of(new BufferText('a\r\nxb\r\n')),
    }).state
    expect(known.field(buffer).text).toBe('a\r\nxb\r\n')
    // A rule added a change that the sender could not know of.
    const other = editor(text).update({
      changes: { from: 2, insert: 'xy' },
      effects: exact.of(new BufferText('a\r\nxb\r\n')),
    }).state
    expect(other.field(buffer).text).toBe('a\r\nxyb\r\n')
  })

  it.each([true, false])('orders the endings of grouped deletes (backward %s)', (backward) => {
    const text = 'a\r\nb\nc\rd'
    let state = editor(text)
    for (let i = 0; i < 5; i++) {
      const from = backward ? 5 - i : 1
      state = state.update({
        changes: { from, to: from + 1 },
        userEvent: backward ? 'delete.backward' : 'delete.forward',
      }).state
    }
    expect(state.field(buffer).text).toBe('ad')
    undo({
      state,
      dispatch: (tr) => {
        state = tr.state
      },
    })
    expect(state.field(buffer).text).toBe(text)
  })

  it('selects emoji across a CRLF and leaves mixed endings, trailing spaces and absent final newline intact', () => {
    const text = 'one  \r\n😀\r\ntwo\nthree\rfour'
    let state = editor(text)
    state = state.update({ selection: { anchor: 6, head: 12 } }).state
    expect(selection(state)).toEqual({ from: 7, to: 14, quote: '😀\r\ntwo' })
    state = state.update(state.replaceSelection('new\nlines')).state
    expect(state.field(buffer).text).toBe('one  \r\nnew\r\nlines\nthree\rfour')
  })

  it('keeps two line breaks when deleting between a standalone CR and LF', () => {
    const original = 'A\rMiddle\nB'
    let state = editor(original)
    const dispatch = (tr: Transaction) => {
      state = tr.state
    }
    state = state.update({ changes: { from: 2, to: 8 } }).state
    expect(state.field(buffer).text).toBe('A\r\n\nB')
    expect(state.field(buffer).raw(state.doc.length)).toBe(state.field(buffer).text.length)
    undo({ state, dispatch })
    expect(state.field(buffer).text).toBe(original)
    redo({ state, dispatch })
    expect(state.field(buffer).text).toBe('A\r\n\nB')
  })

  it('round-trips grouped deletes across all combinations of CR, LF and CRLF', () => {
    const breaks = ['\r', '\n', '\r\n']
    for (const first of breaks)
      for (const second of breaks)
        for (const third of breaks) {
          const text = 'A' + first + 'B' + second + 'C' + third + 'D'
          const initial = editor(text)
          for (let from = 0; from < initial.doc.length; from++) {
            for (let to = from + 1; to <= initial.doc.length; to++) {
              for (const backward of [true, false]) {
                let state = initial
                for (let i = 0; i < to - from; i++) {
                  const at = backward ? to - i - 1 : from
                  state = state.update({
                    changes: { from: at, to: at + 1 },
                    userEvent: backward ? 'delete.backward' : 'delete.forward',
                  }).state
                }
                const saved = state.field(buffer).text
                const dispatch = (tr: Transaction) => {
                  state = tr.state
                }
                undo({ state, dispatch })
                expect(state.field(buffer).text).toBe(text)
                redo({ state, dispatch })
                expect(state.field(buffer).text).toBe(saved)
              }
            }
          }
        }
  })

  it('gives each break its own ending back when one undo step both typed and deleted some', () => {
    const undone = (text: string, edits: { from: number; to?: number; insert?: string }[]) => {
      let state = editor(text)
      for (const changes of edits) state = state.update({ changes }).state
      undo({ state, dispatch: (tr) => (state = tr.state) })
      expect(state.doc.eq(editor(text).doc)).toBe(true)
      return state.field(buffer).text
    }
    // Enter, Delete and Backspace: the typed break goes away again.
    const text = 'a\nb\r\n'
    expect(
      undone(text, [
        { from: 3, insert: '\n' },
        { from: 4, to: 5 },
        { from: 3, to: 4 },
      ]),
    ).toBe(text)
    // The second deletion surrounds the first.
    expect(
      undone(text, [
        { from: 1, to: 2 },
        { from: 0, to: 3 },
      ]),
    ).toBe(text)
    expect(
      undone('a\r\nb\nc\r\nd', [
        { from: 2, to: 4 },
        { from: 0, to: 4 },
      ]),
    ).toBe('a\r\nb\nc\r\nd')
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

  it('finds words that are there only once in a text that nobody followed', () => {
    const base = 'One\r\n\r\nAnother one\r\nAnother two'
    const patch = (quote: string) => ({
      from: base.indexOf(quote),
      to: base.indexOf(quote) + quote.length,
      quote,
      replacement: 'x',
    })
    // What is new starts like the passage below it.
    const now = new BufferText('One\r\n\r\nA new one\r\n\r\nAnother one\r\nAnother two')
    const prepare = (...quotes: string[]) => new Snapshots().prepare(base, quotes.map(patch), now)
    expect(prepare('Another one', 'two')?.source.text).toBe('One\r\n\r\nA new one\r\n\r\nx\r\nAnother x')
    expect(prepare('Another two', 'Another')).toBeNull()
    // The two passages changed places.
    const swapped = new BufferText('Another two\r\nAnother one')
    expect(new Snapshots().prepare(base, [patch('Another two')], swapped)).not.toBeNull()
    expect(new Snapshots().prepare(base, [patch('Another one'), patch('Another two')], swapped)).toBeNull()
  })

  describe('new lines where somebody else put something', () => {
    const add = (at: number, replacement: string) => [{ from: at, to: at, quote: '', replacement }]
    // Once with an editor that followed the change, and once without one.
    function both(base: string, at: number, other: string, text: string) {
      const snapshots = new Snapshots()
      const state = editor(base)
      snapshots.capture(state.field(buffer))
      const pos = state.field(buffer).cm(at)
      const typing = state.update({ changes: { from: pos, insert: other } })
      snapshots.update(typing.changes, false)
      const now = typing.state.field(buffer)
      return [snapshots, new Snapshots()].map(
        (from) => from.prepare(base, add(at, text), now)?.source.text ?? null,
      )
    }
    const twice = (text: string | null) => [text, text]

    it('puts them after that', () => {
      expect(both('One.', 4, '\n\n# Sea\n\nBlue.', '\n\n# Desert\n\nDry.')).toEqual(
        twice('One.\n\n# Sea\n\nBlue.\n\n# Desert\n\nDry.'),
      )
      expect(both('One.\n', 5, '\nSea.', '\nDesert.')).toEqual(twice('One.\n\nSea.\n\nDesert.'))
      expect(both('One.\n\n', 6, 'Sea.\n', 'Desert.\n')).toEqual(twice('One.\n\nSea.\n\nDesert.\n'))
      expect(both('', 0, 'Sea.', 'Desert.')).toEqual(twice('Sea.\n\nDesert.'))
      // A comparison cannot tell a line put below the first one from one above the last.
      expect(both('- a\n- z', 3, '\n- b', '\n- c')).toEqual(['- a\n- b\n- c\n- z', '- a\n- c\n- b\n- z'])
      expect(both('One.\r\nTwo.', 4, '\nSea.', '\r\nDesert.')).toEqual([
        'One.\r\nSea.\r\nDesert.\r\nTwo.',
        'One.\r\nDesert.\r\nSea.\r\nTwo.',
      ])
    })

    it('leaves the line of somebody who writes there whole', () => {
      expect(both('One.', 4, ' And so on', '\n\nDesert.')).toEqual(twice('One. And so on\n\nDesert.'))
      expect(both('One.\nTwo.', 5, 'Not ', 'Desert.\n')).toEqual(twice(null))
    })

    it('adds neither a part of a line nor the same lines twice', () => {
      expect(both('One two', 3, ',', ',')).toEqual(twice(null))
      expect(both('One two', 3, ' and', ' or')).toEqual(twice(null))
      expect(both('One.', 4, '\n\nSea.', '\n\nSea.')).toEqual(twice(null))
    })
  })

  it('rejects invalid UTF-16, line-ending splits and overlapping edits before changing anything', () => {
    const snapshots = new Snapshots(),
      value = new BufferText('😀\r\ntext')
    for (const offset of [1, 3]) {
      expect(
        snapshots.prepare(value.text, [{ from: offset, to: offset, quote: '', replacement: 'x' }], value),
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

  it('minimizes context-padded patches and aligns insertions to line boundaries while preserving mixed endings on undo', () => {
    const text = '# 🏠 One\r\n\r\na\r\n\n# 🏠 Two\r\n\r\nb'
    let state = editor(text)
    const snapshots = new Snapshots()
    const base = snapshots.capture(state.field(buffer))
    const quote = '# 🏠 Two'
    const from = text.indexOf(quote)
    const edit = snapshots.prepare(
      base,
      [{ from, to: from + quote.length, quote, replacement: '# 🏡 Mid\r\n\r\nm\r\n\r\n# 🏠 Two' }],
      state.field(buffer),
    )!
    // Insertion lands right before "# 🏠 Two" without touching the heading itself.
    expect(edit.edits).toEqual([{ from: 13, to: 13, insert: '# 🏡 Mid\n\nm\n\n' }])
    state = state.update({
      changes: edit.edits,
      effects: exact.of(edit.source),
      annotations: isolateHistory.of('full'),
    }).state
    expect(state.field(buffer).text).toBe('# 🏠 One\r\n\r\na\r\n\n# 🏡 Mid\r\n\r\nm\r\n\r\n# 🏠 Two\r\n\r\nb')
    undo({
      state,
      dispatch: (tr) => {
        state = tr.state
      },
    })
    expect(state.field(buffer).text).toBe(text)
  })
})
