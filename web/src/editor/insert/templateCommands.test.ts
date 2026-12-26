// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { Entry } from '../../api'
import { templateCommands } from './templateCommands'
import { openNote } from '../testing/testNote'
import type { EditorProps } from '../types'

const entry = { id: 'template', path: 'Templates/Greeting.md', kind: 'note' } as Entry

describe('a template that is still being read', () => {
  async function pick(text: string, template: string, typed?: string) {
    let arrive = (_: { text: string }) => {}
    const props = {
      doc: { id: 'note', path: 'Note.md' },
      read: () => new Promise((resolve) => (arrive = resolve)),
      pageTitle: () => 'Note',
    } as unknown as EditorProps
    const note = await openNote(text)
    const from = typed ? text.indexOf(typed) : 0
    const done = templateCommands(() => props).insert(
      note.view,
      entry,
      typed ? { from, to: from + typed.length } : undefined,
    )
    return {
      ...note,
      arrive: async () => {
        arrive({ text: template })
        await done
      },
    }
  }

  it('goes below what was typed on the empty page', async () => {
    const { view, text, arrive } = await pick('', 'Hello')
    view.dispatch({ changes: { from: 0, insert: 'Mine' } })
    await arrive()
    expect(text()).toBe('Mine Hello')
  })
  it('takes the place of its command only while that is there', async () => {
    const { text, arrive } = await pick('One\n\n/greet', 'Hello', '/greet')
    await arrive()
    expect(text()).toBe('One\n\nHello')
    const other = await pick('One\n\n/greet', 'Hello', '/greet')
    other.sync('/greet')
    await other.arrive()
    expect(other.text()).toBe('/greet')
  })
})
