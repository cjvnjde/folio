import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { buffer, BufferText } from './text/buffer'
import { caretAtOpen, newFirstLine } from './firstLine'

function open(text: string) {
  const state = EditorState.create({ doc: text, extensions: buffer.init(() => new BufferText(text)) })
  const next = state.update(newFirstLine(state)).state
  const at = next.field(buffer).raw(next.selection.main.head)
  const written = next.field(buffer).text
  return written.slice(0, at) + '‸' + written.slice(at)
}
const caret = (text: string) => text.slice(0, caretAtOpen(text)) + '‸' + text.slice(caretAtOpen(text))

describe('Enter in the title', () => {
  it('adds a line above the text', () => {
    expect(open('Body')).toBe('‸\nBody')
    expect(open('---\n\nBody\n\n---\n')).toBe('‸\n---\n\nBody\n\n---\n')
  })
  it('adds it below the properties', () => {
    expect(open('---\ntitle: x\n---\nBody')).toBe('---\ntitle: x\n---\n‸\nBody')
    expect(open('---\ntitle: x\n...\nBody')).toBe('---\ntitle: x\n...\n‸\nBody')
    expect(open('---\r\ntitle: x\r\n---\r\nBody')).toBe('---\r\ntitle: x\r\n---\r\n‸\r\nBody')
  })
  it('needs no new line in an empty note, unless it ends with its properties', () => {
    expect(open('')).toBe('‸')
    expect(open('---\ntitle: x\n---\n')).toBe('---\ntitle: x\n---\n‸')
    expect(open('---\ntitle: x\n---')).toBe('---\ntitle: x\n---\n‸')
  })
})

describe('the caret of a note that opens', () => {
  it('is on the first line of text', () => {
    expect(caret('Body')).toBe('‸Body')
    expect(caret('---\ntitle: x\n---\n\nBody')).toBe('---\ntitle: x\n---\n\n‸Body')
    expect(caret('---\ntitle: x\n---')).toBe('---\ntitle: x\n---‸')
  })
})
