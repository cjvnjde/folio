import type { StateCommand } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { breakCode, indentCode, joinCode, outdentCode } from './quotedCode'
import { del, editorState, show } from '../testing/testState'

// The note after a command, or null when it leaves the key to another one.
function run(command: StateCommand, marked: string, props = {}) {
  let state = editorState(marked, props)
  return command({ state, dispatch: (tr) => (state = tr.state) }) ? show(state) : null
}

describe('code in a quote', () => {
  it('goes on with the marks of the quote', () => {
    expect(run(breakCode, '> ```\n>   a‸b\n> ```')).toBe('> ```\n>   a\n>   ‸b\n> ```')
    expect(run(breakCode, '> - x\n>   ```\n>   a‸\n>   ```')).toBe('> - x\n>   ```\n>   a\n>   ‸\n>   ```')
    expect(run(breakCode, '```\n> a‸\n```')).toBeNull()
    expect(run(breakCode, '> a‸')).toBeNull()
  })

  it('joins its lines without the marks', () => {
    expect(run(joinCode, '> ```\n> a\n> ‸b\n> ```')).toBe('> ```\n> a‸b\n> ```')
    expect(show(del(editorState('> ```\n> a‸\n> b\n> ```')))).toBe('> ```\n> a‸b\n> ```')
    expect(run(joinCode, '> ```\n> ‸a\n> ```')).toBe('> ```\n> ‸a\n> ```')
    expect(run(joinCode, '> ```\n> ‸\n> a\n> ```')).toBe('> ```\n> ‸a\n> ```')
    expect(run(joinCode, '> ```\n> ‸\n> ```')).toBe('> ‸')
    expect(run(joinCode, '> ‸b')).toBeNull()
    // Source shows the marks, and there they go like any text.
    expect(run(joinCode, '> ```\n> a\n> ‸b\n> ```', { source: true })).toBeNull()
  })

  it('is indented behind the marks', () => {
    expect(run(indentCode, '> ```\n> ‸a\n> b‸\n> ```')).toBe('> ```\n>   ‸a\n>   b‸\n> ```')
    expect(run(outdentCode, '> ```\n>    a‸\n> ```')).toBe('> ```\n>  a‸\n> ```')
    expect(run(indentCode, '> ```\n> a‸\n> ```\n> b‸')).toBeNull()
  })
})
