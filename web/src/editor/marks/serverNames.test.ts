// @vitest-environment jsdom
import { CompletionContext } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { markdownSupport } from '../../markdown/grammar'
import { openEditor } from '../testing/testMount'
import type { EditorProps } from '../types'
import { namesAtEnd, serverSuggestions } from './serverNames'

const servers = ['English', 'Tracker'].map((name) => ({ name, host: name.toLowerCase() + '.example' }))
const doc = (path: string, text: string) => ({ id: path, path, text, threads: [], kind: 'note' }) as never

describe('the MCP servers in a note', () => {
  async function labels(path: string, text: string, more: Partial<EditorProps> = {}) {
    const editor = await openEditor(text, { doc: doc(path, text), servers, ...more })
    const shown = () =>
      Array.from(editor.view.contentDOM.querySelectorAll<HTMLElement>('.folio-server'), (label) => [
        label.textContent,
        label.title,
      ])
    return { ...editor, shown }
  }

  it.each(['Words/Project.md', 'Skills/New word.md', 'Automations/New word.md'])(
    'have labels in %s',
    async (path) => {
      const {
        shown,
        do: act,
        close,
      } = await labels(
        path,
        'Look it up in @english, then ask **@Tracker**. Not `@English`, @Englishman or me@English.\n\n    @English\n',
      )
      const both = [
        ['@english', 'MCP server english.example'],
        ['@Tracker', 'MCP server tracker.example'],
      ]
      expect(shown()).toEqual(both)
      await act((view) => view.dispatch({ changes: { from: 0, insert: '@Tracker or ' } }))
      expect(shown()).toEqual([both[1], ...both])
      await close()
    },
  )

  it('have labels in the instructions of any note, and nowhere else in it', async () => {
    const text = '---\ninstructions: |\n  Use @English.\nsource: "@Tracker"\n---\nAsk @English'
    const { shown, close } = await labels('Words/Vocabulary.md', text, { source: true })
    expect(shown().map(([name]) => name)).toEqual(['@English'])
    await close()
  })

  it('get their labels when the app knows them, and lose them with the assistant', async () => {
    const { shown, update, close } = await labels('Words/Project.md', 'Use @English', { servers: undefined })
    expect(shown()).toEqual([])
    await update({ servers })
    expect(shown()).toHaveLength(1)
    await update({ servers: undefined })
    expect(shown()).toEqual([])
    await close()
  })
})

describe('an "@"', () => {
  function offered(path: string, marked: string, known = servers) {
    const at = marked.indexOf('|')
    const text = marked.replace('|', '')
    const state = EditorState.create({ doc: text, extensions: [markdownSupport] })
    const source = serverSuggestions(() => ({ doc: doc(path, text), servers: known }))
    const result = source(new CompletionContext(state, at, false))
    return result?.options.map(({ label }) => text.slice(0, result.from) + label)
  }

  it('offers the servers where the assistant follows the text', () => {
    expect(offered('Project.md', 'Use @|')).toEqual(['Use @English', 'Use @Tracker'])
    expect(offered('Words/Project.md', 'Use @TR|')).toEqual(['Use @Tracker'])
    expect(offered('Skills/A.md', 'Use (@glish|')).toEqual(['Use (@English'])
    expect(offered('Automations/A.md', 'Use (@glish|')).toEqual(['Use (@English'])
    const header = '---\ninstructions: Use '
    expect(offered('A.md', header + '@en|\n---\n')).toEqual([header + '@English'])
  })

  it('offers none elsewhere', () => {
    expect(offered('Words/A.md', 'Use @|')).toBeUndefined()
    expect(offered('A.md', '---\nstatus: "@|"\n---\n')).toBeUndefined()
    expect(offered('Project.md', 'Use `@|`')).toBeUndefined()
    expect(offered('Project.md', 'me@|')).toBeUndefined()
    expect(offered('Project.md', 'Use @|', [])).toBeUndefined()
  })

  it('leaves Enter alone after a whole name', () => {
    expect(offered('Project.md', 'Use @english|')).toBeUndefined()
    expect(namesAtEnd('Use @english', servers)!.names).toEqual([])
  })
})
