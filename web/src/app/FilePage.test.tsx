// @vitest-environment jsdom
import '../editor/testing/testDom'
import { act, type ComponentProps } from 'react'
import { undoDepth } from '@codemirror/commands'
import { language } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { Entry } from '../api'
import { openFileNow, quoteOpenFile, setFullBar } from '../editor/parts/fullView'
import type { AssetPage, Vault } from '../sync/types'
import { render } from '../ui/testing'
import { FilePage } from './FilePage'

const entry = (path: string, hash = '1'): Entry => ({
  id: path,
  path,
  kind: 'asset',
  revision: 1,
  size: 2048,
  hash,
})

let stored: string
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async () => new Response(stored))
})

const onSave = () => {}
function open(file: Entry, vault: Partial<Vault>) {
  const page = (file: Entry, props: Partial<ComponentProps<typeof FilePage>> = {}) => (
    <FilePage
      entry={file}
      vault={{ ...vault, entries: [file] } as Vault}
      dark={false}
      vimMode={false}
      assets=""
      onSave={onSave}
      onLink={() => {}}
      {...props}
    />
  )
  const { host, rerender, unmount } = render(page(file))
  // What is in it goes a moment later.
  const close = () => act(async () => unmount())
  onTestFinished(close)
  return { host, close, show: (...now: Parameters<typeof page>) => rerender(page(...now)) }
}
/** Waits for the part that downloads on demand. */
async function until(check: () => unknown) {
  while (!check()) await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
}

it('shows a table, and each new version of it in place', async () => {
  stored = 'Name,Price\nCoffee,3\n'
  const assetURL = async (id: string) => id
  const { host, show } = open(entry('Food/prices.csv'), { assetURL, editAsset: vi.fn() })
  await until(() => host.querySelector('.file-table'))

  const table = host.querySelector('.file-table')!
  stored = 'Name,Price\nTea,2\n'
  show(entry('Food/prices.csv', '2'))
  await until(() => table.textContent.includes('Tea'))
  expect(host.querySelector('.file-table')).toBe(table)
})

it('says that a file is opening until it is there', async () => {
  stored = 'Name,Price\nCoffee,3\n'
  let arrive!: () => void
  const there = new Promise<void>((resolve) => (arrive = resolve))
  const { host } = open(entry('prices.csv'), { assetURL: (id) => there.then(() => id) })
  const wait = () => host.querySelector('.loading.is-late')
  expect(wait()!.textContent).toBe('Opening…')
  arrive()
  await until(() => host.querySelector('.file-table'))
  expect(wait()).toBeNull()
})

it('has the tools of the file in the header, and no way back to a note', async () => {
  stored = 'Name,Price\nCoffee,3\n'
  const bar = document.body.appendChild(document.createElement('div'))
  setFullBar(bar)
  const names = () => [...bar.querySelectorAll('button')].map(({ ariaLabel }) => ariaLabel)
  const file = entry('prices.csv')
  const assetURL = async (id: string) => id
  const { host, show, close } = open(file, { assetURL, editAsset: vi.fn() })
  await until(() => host.querySelector('.file-table'))
  expect(names()).toEqual(['Undo', 'Redo'])
  expect(openFileNow()).toEqual({ id: 'prices.csv' })
  // With a chat beside it, that gets a part of the file.
  const toChat = vi.fn()
  await act(async () => show(file, { toChat, place: { place: 'row 1, column Price' } }))
  expect(names()).toEqual(['Undo', 'Redo', 'Add to chat'])
  await until(() => openFileNow()!.selected)
  expect(quoteOpenFile()).toBe(true)
  expect(toChat).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ quote: '3', file: 'prices.csv', place: 'row 1, column Price' }),
  )
  await close()
  expect(openFileNow()).toBeUndefined()
  act(() => setFullBar(null))
  bar.remove()
})

it('leaves the focus with the chat beside it', async () => {
  const openAsset = async () => ({ text: 'a = 1\n', changed() {}, close: async () => 'hash' })
  const alone = open(entry('settings.toml'), { openAsset })
  await until(() => alone.host.querySelector('.cm-content'))
  expect(document.activeElement).toBe(alone.host.querySelector('.cm-content'))
  await alone.close()
  const { host, show } = open(entry('other.toml'), { openAsset })
  show(entry('other.toml'), { toChat: vi.fn() })
  const field = document.body.appendChild(document.createElement('input'))
  field.focus()
  await until(() => host.querySelector('.cm-content'))
  expect(document.activeElement).toBe(field)
  field.remove()
})

it('says why a table does not show', async () => {
  const assetURL = vi.fn().mockRejectedValue(new Error('This file is not on this device yet'))
  const { host } = open(entry('prices.csv'), { assetURL })
  await until(() => host.querySelector('.loading:not(.is-late)'))
  expect(host.textContent).toContain('This file is not on this device yet')
})

it('changes text, keeps its line ends and saves it when the page closes', async () => {
  const saved = vi.fn(async () => 'hash')
  const changed = vi.fn()
  let page: AssetPage
  const openAsset = vi.fn(async (_: string, opened: AssetPage) => {
    page = opened
    return { text: 'a = 1\r\nb = 2\r\n', changed, close: saved }
  })
  const { host, close } = open(entry('settings.toml'), { openAsset })
  await until(() => host.querySelector('.cm-content'))
  const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!
  expect(host.querySelector('.cm-lineNumbers')).not.toBeNull()

  act(() => view.dispatch({ changes: { from: 4, to: 5, insert: '7' } }))
  expect(changed).toHaveBeenCalledOnce()
  expect(page!.read()).toBe('a = 7\r\nb = 2\r\n')

  // From another device, which needs no saving here.
  act(() => page.show('a = 7\r\nb = 3\r\n'))
  expect(view.state.doc.toString()).toBe('a = 7\nb = 3\n')
  expect(page!.read()).toBe('a = 7\r\nb = 3\r\n')
  expect(changed).toHaveBeenCalledOnce()
  expect(saved).not.toHaveBeenCalled()
  await close()
  expect(saved).toHaveBeenCalled()
})

it('goes on with the text when the file gets another name', async () => {
  const openAsset = vi.fn(async () => ({ text: 'a = 1\n', changed() {}, close: async () => 'hash' }))
  const file = entry('settings.txt')
  const { host, show } = open(file, { openAsset })
  await until(() => host.querySelector('.cm-content'))
  const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!
  act(() => view.dispatch({ changes: { from: 4, to: 5, insert: '7' }, selection: { anchor: 5 } }))
  show({ ...file, path: 'settings.toml' })
  // It gets the colors of its new kind.
  await until(() => view.state.facet(language))
  expect(EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)).toBe(view)
  expect(view.contentDOM.ariaLabel).toBe('settings.toml')
  expect(view.state.selection.main.head).toBe(5)
  expect(undoDepth(view.state)).toBe(1)
  expect(openAsset).toHaveBeenCalledOnce()
})

it('says why text does not open', async () => {
  const openAsset = vi.fn().mockRejectedValue(new Error('its text is not in UTF-8'))
  const { host } = open(entry('old.txt'), { openAsset })
  await until(() => host.querySelector('.loading:not(.is-late)'))
  expect(host.textContent).toContain('its text is not in UTF-8')
})
