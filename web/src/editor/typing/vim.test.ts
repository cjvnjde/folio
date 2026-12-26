// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { openEditor } from '../testing/testMount'
import { loadVim } from './vim'

afterEach(() => vi.restoreAllMocks())

it('opens no note until the keys of Vim are here', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await expect(openEditor('text', { vimMode: true })).rejects.toThrow('reload')
  await loadVim()
  const onSave = vi.fn()
  const note = await openEditor('one two', { vimMode: true, onSave })
  const press = (key: string) =>
    note.do((view) =>
      view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })),
    )
  for (const key of ['g', 'g', '0', 'd', 'w']) await press(key)
  expect(note.saved()).toBe('two')
  await note.close()
})
