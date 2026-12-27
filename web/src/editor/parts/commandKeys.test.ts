// @vitest-environment jsdom
import { searchPanelOpen } from '@codemirror/search'
import { expect, it, onTestFinished, vi } from 'vitest'
import { setShortcuts, type Shortcuts } from '../../ui/commands'
import { openEditor, pressKey } from '../testing/testMount'
import { show } from '../testing/testState'

const ctrl = { ctrlKey: true }

/** Opens a note where "‸" marks the selection, with these keys. */
async function open(marked: string, shortcuts: Shortcuts = {}) {
  setShortcuts(shortcuts)
  const [before, selected = ''] = marked.split('‸')
  const editor = await openEditor(marked.replaceAll('‸', ''))
  const { view } = editor
  onTestFinished(async () => {
    setShortcuts({})
    await editor.close()
  })
  await editor.do(() =>
    view.dispatch({ selection: { anchor: before.length, head: before.length + selected.length } }),
  )
  /** Tells whether the app or the browser may still act on the keys. */
  async function press(key: string, held: KeyboardEventInit = ctrl) {
    let free = true
    await editor.do(() => (free = pressKey(view, key, held)))
    return free
  }
  return { view, press }
}

it('formats with the default keys', async () => {
  const { view, press } = await open('a ‸word‸ b')
  expect(await press('b')).toBe(false)
  expect(show(view.state)).toBe('a **‸word‸** b')
})

it('formats with the keys that the owner chose, also while the note is open', async () => {
  const { view, press } = await open('a ‸word‸ b', { bold: ['Mod-d'] })
  expect(await press('b')).toBe(true)
  // CodeMirror would select the next "word" with it.
  expect(await press('d')).toBe(false)
  expect(view.state.sliceDoc()).toBe('a **word** b')
  setShortcuts({ italic: ['Mod-d'], bold: [] })
  await press('d')
  expect(view.state.sliceDoc()).toBe('a ***word*** b')
})

it('leaves the keys of the app to the app, even if CodeMirror has a use for them', async () => {
  const { view, press } = await open('‸word‸ word', { chat: ['Mod-d'] })
  expect(await press('d')).toBe(true)
  expect(view.state.selection.main.to).toBe(4)
  setShortcuts({})
  expect(await press('d')).toBe(false)
})

it('needs selected text for a link, because the same keys search', async () => {
  const { press } = await open('a word')
  expect(await press('k')).toBe(true)
})

it('moves blocks and finds words with other keys', async () => {
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {})
  const { view, press } = await open('one\n\n‸two', { up: ['Mod-Shift-u'], find: ['F6'] })
  expect(await press('ArrowUp', { altKey: true })).toBe(true)
  await press('U', { ctrlKey: true, shiftKey: true })
  expect(view.state.sliceDoc()).toBe('two\n\none')
  expect(await press('f')).toBe(true)
  await press('F6', {})
  expect(searchPanelOpen(view.state)).toBe(true)
})
