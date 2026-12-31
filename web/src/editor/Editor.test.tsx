// @vitest-environment jsdom
import {
  cursorCharLeft,
  cursorCharRight,
  cursorDocStart,
  deleteCharBackward,
  redo,
  selectAll,
  undo,
} from '@codemirror/commands'
import {
  closeSearchPanel,
  findNext,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  setSearchQuery,
} from '@codemirror/search'
import type { EditorView } from '@codemirror/view'
import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { findQuery } from './parts/FindPanel'
import { sizesFor } from './render/layout'
import { openEditor } from './testing/testMount'
import { settled } from './testing/testNote'
import { keepState } from '../sync/appState'

const type = (text: string) => (view: EditorView) =>
  view.dispatch({ ...view.state.replaceSelection(text), userEvent: 'input.type' })
const caret = (anchor: number) => (view: EditorView) => view.dispatch({ selection: { anchor } })

describe('an open note', () => {
  it('saves what is typed with the line endings of the file', async () => {
    const editor = await openEditor('one\r\ntwo\nthree')
    await editor.do(caret(3))
    await editor.do(type(' more'))
    expect(editor.saved()).toBe('one more\r\ntwo\nthree')
    await editor.do(selectAll)
    await editor.do(deleteCharBackward)
    await editor.do(undo)
    expect(editor.saved()).toBe('one more\r\ntwo\nthree')
    await editor.do(undo)
    expect(editor.saved()).toBe('one\r\ntwo\nthree')
    await editor.do(redo)
    expect(editor.saved()).toBe('one more\r\ntwo\nthree')
    await editor.close()
  })

  it('takes a change from elsewhere, and undo leaves that change alone', async () => {
    const editor = await openEditor('one\n\ntwo')
    await editor.do(caret(3))
    await editor.do(type('!'))
    await editor.receive('one!\n\ntwo and three')
    expect(editor.view.state.doc.toString()).toBe('one!\n\ntwo and three')
    await editor.do(undo)
    expect(editor.saved()).toBe('one\n\ntwo and three')
    await editor.close()
  })

  it('keeps its undo history while another note is open', async () => {
    const first = await openEditor('one')
    await first.do(caret(3))
    await first.do(type('!'))
    await first.close()
    const again = await openEditor('one!', {}, first.recent)
    await again.do(undo)
    expect(again.saved()).toBe('one')
    await again.close()
  })

  it('finds and replaces the text as it is typed', async () => {
    const editor = await openEditor('a\\n b\\n')
    const status = () => editor.host.querySelector('[role=status]')!.textContent
    await editor.do((view) => {
      view.dispatch({ selection: { anchor: 0, head: 3 } })
      openSearchPanel(view)
    })
    expect(getSearchQuery(editor.view.state).literal).toBe(true)
    expect(status()).toBe('1 / 1')
    await editor.do((view) => {
      view.dispatch({ effects: setSearchQuery.of(findQuery('\\n', '\\t')) })
      findNext(view)
    })
    expect(status()).toBe('2 / 2')
    await editor.do(replaceAll)
    expect(editor.saved()).toBe('a\\t b\\t')
    await editor.close()
  })

  it('pre-fills Find and selects the first match when find receives a query', async () => {
    const editor = await openEditor('flour, milk, sugar, eggs')
    await editor.do(() => editor.handle.find('sugar'))
    expect(getSearchQuery(editor.view.state).search).toBe('sugar')
    const { from, to } = editor.view.state.selection.main
    expect(editor.view.state.sliceDoc(from, to)).toBe('sugar')
    await editor.close()
  })

  it('has the toolbar for selected text, but not for a match of the search', async () => {
    const onSelection = vi.fn()
    const editor = await openEditor('one two', { onSelection })
    const one = expect.objectContaining({ quote: 'one' })
    await editor.do((view) => view.dispatch({ selection: { anchor: 0, head: 3 }, userEvent: 'select' }))
    await vi.waitFor(() => expect(onSelection).toHaveBeenLastCalledWith(one, expect.any(DOMRect)))
    await editor.do(caret(7))
    await vi.waitFor(() => expect(onSelection).toHaveBeenLastCalledWith(null, null))
    await editor.do((view) => {
      openSearchPanel(view)
      view.dispatch({ effects: setSearchQuery.of(findQuery('one')) })
      findNext(view)
      closeSearchPanel(view)
    })
    await vi.waitFor(() => expect(onSelection).toHaveBeenLastCalledWith(one, null))
    await editor.close()
  })

  it('moves over an escaped character in one step', async () => {
    const editor = await openEditor('a \\# b')
    const head = () => editor.view.state.selection.main.head
    await editor.do(caret(2))
    await editor.do(cursorCharRight)
    expect(head()).toBe(4)
    await editor.do(cursorCharLeft)
    expect(head()).toBe(2)
    await editor.do(cursorCharRight)
    await editor.do(deleteCharBackward)
    expect(editor.saved()).toBe('a  b')
    await editor.close()
  })
})

describe('the caret beside the property table', () => {
  const header = '---\ntitle: x\n---'

  it('stays below the table, except in Source', async () => {
    const editor = await openEditor(header + '\nBody')
    const head = () => editor.view.state.selection.main.head
    expect(head()).toBe(header.length + 1)
    await editor.do(cursorDocStart)
    expect(head()).toBe(header.length + 1)
    await editor.do(deleteCharBackward)
    expect(editor.saved()).toBe(header + '\nBody')
    await editor.update({ source: true })
    await editor.do(caret(5))
    expect(head()).toBe(5)
    await editor.update({ source: false })
    expect(head()).toBe(header.length + 1)
    await editor.close()
  })

  it('writes on a new line when the note has no text yet', async () => {
    const editor = await openEditor(header)
    await editor.do(deleteCharBackward)
    expect(editor.saved()).toBe(header)
    await editor.do(type('x'))
    expect(editor.saved()).toBe(header + '\nx')
    await editor.close()
  })

  it('moves down with the text when a note gets its first properties', async () => {
    const editor = await openEditor('Body')
    await editor.do((view) =>
      view.dispatch({ changes: { from: 0, insert: header + '\n' }, userEvent: 'input.properties' }),
    )
    expect(editor.view.state.selection.main.head).toBe(header.length + 1)
    await editor.close()
  })
})

describe('what the app asks of the editor', () => {
  it('goes to a heading, a block or an offset', async () => {
    const editor = await openEditor('# One\r\n\r\ntext ^here\r\n\r\n## Two\r\n')
    const line = () => editor.view.state.doc.lineAt(editor.view.state.selection.main.head).text
    await editor.do(() => editor.handle.jump('#two'))
    expect(line()).toBe('## Two')
    await editor.do(() => editor.handle.jump('^here'))
    expect(line()).toBe('text ^here')
    await editor.do(() => editor.handle.jump(9, 13))
    expect(editor.handle.getSelection()?.quote).toBe('text')
    expect(editor.errors).toEqual([])
    await editor.do(() => editor.handle.jump('#three'))
    expect(editor.errors).toEqual(['Heading or block not found'])
    await editor.close()
  })

  it('adds a file on a line of its own below what is being read, as one step to undo', async () => {
    const text = '# One\r\n\r\n- first\r\n- second\r\n\r\nLast words.\r\n'
    const editor = await openEditor(text)
    await editor.do(caret(3))
    await editor.do(() => expect(editor.handle.addEmbed('![Fox](Fox.png)')).toBe(true))
    expect(editor.handle.getText()).toBe(text.replace('# One\r\n', '# One\r\n\r\n![Fox](Fox.png)\r\n'))
    await editor.do((view) => void undo(view))
    expect(editor.handle.getText()).toBe(text)
    await editor.close()
  })

  it('applies an edit of the assistant to a text that was edited since', async () => {
    const editor = await openEditor('one\r\n\r\ntwo\r\n')
    const base = editor.handle.getText()
    await editor.do(caret(0))
    await editor.do(type('> '))
    const patch = { from: 7, to: 10, quote: 'two', replacement: 'three' }
    let applied = false
    await editor.do(() => (applied = editor.handle.apply(base, [patch])))
    expect(applied).toBe(true)
    expect(editor.saved()).toMatch(/one\r\n\r\nthree\r\n$/)
    await editor.do(undo)
    expect(editor.saved()).toMatch(/one\r\n\r\ntwo\r\n$/)
    await editor.close()
  })

  it('gives blocks another size in the same step as an edit of the assistant', async () => {
    const text = 'One\r\n\r\n![[a.png]]\r\n\r\nEnd'
    const entries = ['a.png', 'b.png'].map((path) => ({
      id: path,
      path,
      kind: 'asset',
      hash: path,
      revision: 1,
    }))
    const editor = await openEditor(text, { entries, assetURL: async () => 'data:,' } as never)
    const sizes = sizesFor.get(editor.view)!
    const widthOf = (name: string) => {
      const at = editor.view.state.doc.toString().indexOf(`![[${name}]]`)
      return at < 0 ? undefined : sizes.get(at, 'embed', at + 10)?.width
    }
    const size = (after: string, name: string, width: number) => {
      const quote = `![[${name}]]`
      const from = after.indexOf(quote)
      return { from, to: from + quote.length, quote, layout: { width } }
    }
    const patches = [
      { from: 0, to: 3, quote: 'One', replacement: 'Twenty\r\n\r\none' },
      { from: text.length - 3, to: text.length, quote: 'End', replacement: '![[b.png]]' },
    ]
    const after = 'Twenty\r\n\r\none\r\n\r\n![[a.png]]\r\n\r\n![[b.png]]'
    const wanted = [size(after, 'a.png', 300), size(after, 'b.png', 200)]
    editor.handle.getText()
    // The owner went on typing while the assistant worked.
    await editor.do((view) =>
      view.dispatch({ changes: { from: 3, insert: '\n\nTyped' }, userEvent: 'input.type' }),
    )
    await editor.do(() => expect(editor.handle.apply(text, patches, wanted)).toBe(true))
    expect(editor.handle.getText()).toBe(after.replace('one', 'one\r\n\r\nTyped'))
    expect([widthOf('a.png'), widthOf('b.png')]).toEqual([300, 200])
    await editor.do(undo)
    expect(editor.handle.getText()).toBe(text.replace('One', 'One\r\n\r\nTyped'))
    expect(widthOf('a.png')).toBeUndefined()
    await editor.do(redo)
    expect([widthOf('a.png'), widthOf('b.png')]).toEqual([300, 200])
    // Nothing changes when one of the sizes is for no block.
    await editor.do(undo)
    const before = editor.handle.getText()
    const typed = before.indexOf('Typed')
    const patch = { from: typed, to: typed + 5, quote: 'Typed', replacement: 'Written' }
    const wrong = { from: typed, to: typed + 7, quote: 'Written', layout: { width: 300 } }
    expect(() => editor.handle.apply(before, [patch], [wrong])).toThrow('does not fit')
    expect(editor.handle.getText()).toBe(before)
    await editor.close()
  })

  it('tells what the assistant wrote from what the owner changed', async () => {
    const onChange = vi.fn()
    const editor = await openEditor('one', { onChange })
    const patch = { from: 0, to: 3, quote: 'one', replacement: 'two' }
    await editor.do(() => editor.handle.apply('one', [patch]))
    expect(onChange).toHaveBeenLastCalledWith('two', true)
    await editor.do(type('A '))
    expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining('A '), false)
    const text = editor.handle.getText()
    await editor.do(() => editor.handle.revise(text, [{ from: 0, to: 0, quote: '', replacement: 'B ' }]))
    expect(onChange).toHaveBeenLastCalledWith('B ' + text, false)
    await editor.close()
  })

  it('leaves a caret where the text around the selection was replaced', async () => {
    const text = 'Some old words.\n\nSecond.'
    const editor = await openEditor(text)
    await editor.do((view) => view.dispatch({ selection: { anchor: 5, head: 8 }, userEvent: 'select' }))
    const patch = { from: 0, to: 15, quote: 'Some old words.', replacement: 'New ones.' }
    await editor.do(() => editor.handle.apply(text, [patch]))
    await editor.do(deleteCharBackward)
    expect(editor.saved()).toBe('New ones\n\nSecond.')
    await editor.do(undo)
    await editor.do(undo)
    expect(editor.saved()).toBe(text)
    await editor.do(redo)
    await editor.do(type('!'))
    expect(editor.saved()).toContain('!')
    expect(editor.saved()).toContain('New ones.')
    await editor.close()
  })

  it('shows the styles of the selected text and changes them', async () => {
    const editor = await openEditor('some words')
    await editor.do((view) => view.dispatch({ selection: { anchor: 5, head: 10 } }))
    await editor.do(() => editor.handle.format('bold'))
    expect(editor.saved()).toBe('some **words**')
    expect(editor.handle.formats()).toEqual(['bold'])
    await editor.do(() => editor.handle.format('h2'))
    expect(editor.handle.blockType()).toBe('h2')
    await editor.close()
  })

  it('leaves the text alone while a field of the note is written', async () => {
    keepState('properties', true)
    const text = '---\ntitle: x\n---\n\nIntro\n\n| a |\n| - |\n| b |\n'
    const editor = await openEditor(text)
    await editor.do((view) => view.dispatch({ selection: { anchor: text.indexOf('Intro') } }))
    await act(settled)
    const property = () => editor.host.querySelector<HTMLElement>('[data-part="value"]')!.focus()
    const cell = () => editor.host.querySelector<HTMLElement>('.fr-grid td')!.click()
    for (const enter of [property, cell]) {
      await editor.do(enter)
      expect(editor.handle.inText()).toBe(false)
      await editor.do(() => {
        editor.handle.format('h1')
        editor.handle.insertBlock('divider')
      })
      expect(editor.saved()).toBe(text)
    }
    await editor.do((view) => {
      view.focus()
      editor.handle.format('h1')
    })
    expect(editor.saved()).toContain('# Intro')
    await editor.close()
  })

  it('formats an open table cell editor directly without touching the note', async () => {
    const text = 'Intro\n\n| a |\n| - |\n| hello |\n'
    const editor = await openEditor(text)
    await act(settled)
    await editor.do(() => editor.host.querySelector<HTMLElement>('.fr-grid td')!.click())
    const cellContent = editor.host.querySelector<HTMLElement>('.fr-cell-editor .cm-content')!
    expect(document.activeElement).toBe(cellContent)
    await editor.do(() => editor.handle.format('bold'))
    expect(document.activeElement).toBe(cellContent)
    expect(editor.saved()).toBe(text)
    await editor.close()
  })
})
