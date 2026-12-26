import { history, redo, undo } from '@codemirror/commands'
import { EditorState, type Transaction } from '@codemirror/state'
import { expect, it } from 'vitest'
import type { Document, Thread } from '../../api'
import { BufferText, buffer } from '../text/buffer'
import { markdownSupport } from '../../markdown/grammar'
import { rememberWidgetEdit, widgetThreads } from './threads'

it('keeps a whole-table discussion on the correct occurrence across edits and undo', () => {
  const quote = '| A | B |\r\n| --- | --- |\n| 🌲 | blue |'
  const text = quote + '\n\n' + quote + '\n'
  const from = text.lastIndexOf(quote),
    to = from + quote.length
  const state = EditorState.create({
    doc: text,
    extensions: [buffer.init(() => new BufferText(text)), markdownSupport, history(), rememberWidgetEdit],
  })
  const at = state.field(buffer).cm(text.lastIndexOf('blue'))
  const thread = { status: 'open', from, to, quote, id: 'whole' } as Thread
  const doc = {
    id: 'note',
    text,
    threads: [
      thread,
      { ...thread, id: 'partial', from: to - 6, to: to - 2, quote: 'blue' },
      { ...thread, id: 'first', from: 0, to: quote.length },
    ],
  } as Document
  const changes = { from: at, to: at + 4, insert: 'green' }
  const tr = state.update({ changes, userEvent: 'input.table' })
  const updated = widgetThreads(tr, doc)
  expect(updated).toHaveLength(1)
  expect(updated[0]).toMatchObject({ id: 'whole', quote: quote.replace('blue', 'green'), from, to: to + 1 })
  let inverse!: Transaction
  expect(
    undo({
      state: tr.state,
      dispatch: (tr) => {
        inverse = tr
      },
    }),
  ).toBe(true)
  expect(
    widgetThreads(inverse, { ...doc, text: tr.state.field(buffer).text, threads: updated })[0],
  ).toMatchObject({ id: 'whole', from, to, quote })
  expect(widgetThreads(state.update({ changes, userEvent: 'input' }), doc)).toEqual([])
  expect(
    widgetThreads(
      state.update({
        changes: { from: state.field(buffer).cm(from), to: state.field(buffer).cm(to), insert: 'paragraph' },
        userEvent: 'undo',
      }),
      doc,
    ),
  ).toEqual([])
})

it('tracks only the edited image during undo and redo', () => {
  const image = '<img src="a.png" width="140">'
  const text = image + '\r\n\r\n' + image
  const state = EditorState.create({
    doc: text,
    extensions: [buffer.init(() => new BufferText(text)), markdownSupport, history(), rememberWidgetEdit],
  })
  const at = state.field(buffer).cm(text.lastIndexOf('a.png'))
  const tr = state.update({
    changes: { from: at, to: at + 5, insert: 'edited.png' },
    userEvent: 'input.ai.thread',
  })
  const next = tr.state.field(buffer).text
  const from = text.lastIndexOf(image)
  const changed = { id: 'second', status: 'open', from, to: next.length, quote: next.slice(from) } as Thread
  const doc = {
    id: 'note',
    text: next,
    threads: [changed, { ...changed, id: 'first', from: 0, to: image.length, quote: image }],
  } as Document
  let inverse!: Transaction
  expect(
    undo({
      state: tr.state,
      dispatch: (value) => {
        inverse = value
      },
    }),
  ).toBe(true)
  const threads = widgetThreads(inverse, doc)
  expect(threads).toHaveLength(1)
  expect(threads[0]).toMatchObject({ id: 'second', from, to: text.length, quote: image })
  let forward!: Transaction
  expect(
    redo({
      state: inverse.state,
      dispatch: (value) => {
        forward = value
      },
    }),
  ).toBe(true)
  expect(widgetThreads(forward, { ...doc, text, threads })[0]).toMatchObject(changed)
})
