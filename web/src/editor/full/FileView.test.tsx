// @vitest-environment jsdom
import '../testing/testDom'
import { act } from 'react'
import { EditorView } from '@codemirror/view'
import { expect, it, onTestFinished, vi } from 'vitest'
import { coverOf } from '../parts/fullView'
import { workspace, type Workspace } from '../text/presentation'
import { openFile } from './openFile'

/** Opens a file over a note, and gives a button of its toolbar by its name. */
async function open(path: string, text: string) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async () => new Response(text))
  const props = {
    entries: [],
    assetURL: async (id: string) => id,
    editAsset: async (_: string, change: (text: string) => Promise<string>) => {
      text = await change(text)
    },
    openAsset: async () => ({ text, changed() {}, close: async () => 'hash' }),
  }
  const note = new EditorView({
    parent: document.body,
    extensions: workspace.of({ props: () => props } as unknown as Workspace),
  })
  const entry = { kind: 'asset', id: path, path, revision: 1, hash: '1', size: text.length } as const
  await act(() => openFile(note, entry))
  onTestFinished(async () => {
    await act(() => coverOf(note)!.leave())
    note.destroy()
  })
  const page = coverOf(note)!
  await vi.waitFor(() => act(async () => expect(page.edit).toBeDefined()))
  const button = (name: string) => page.element.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!
  return { page, button, disabled: () => ['Undo', 'Redo'].map((name) => button(name).disabled) }
}

it.each([
  ['prices.csv', 'Name,Price\nTea,2\n', 'Name,Price\nTea,3\n'],
  ['settings.toml', 'a = 1\n', 'a = 2\n'],
])('has nothing to undo in %s until something changes', async (path, before, after) => {
  const { page, button, disabled } = await open(path, before)
  expect(disabled()).toEqual([true, true])
  await act(() => page.edit!(() => after))
  expect(disabled()).toEqual([false, true])
  await act(async () => button('Undo').click())
  expect(disabled()).toEqual([true, false])
  await act(async () => button('Redo').click())
  expect(disabled()).toEqual([false, true])
})

it('does not call a file a note in its search', async () => {
  const { page, button } = await open('settings.toml', 'a = 1\n')
  // The keys are only in the tooltip.
  expect(button('Find in file').title).toBe('Find in file (Ctrl+F)')
  await act(async () => button('Find in file').click())
  expect(page.element.querySelector('[role=search]')!.ariaLabel).toBe('Find in file')
})
