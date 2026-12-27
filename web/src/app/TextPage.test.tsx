// @vitest-environment jsdom
import '../editor/testing/testDom'
import { act } from 'react'
import { undoDepth } from '@codemirror/commands'
import { language } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import type { AssetPage, Vault } from '../sync/types'
import { render } from '../ui/testing'
import { TextPage } from './TextPage'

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

function open(file: Entry, vault: Partial<Vault>) {
  const page = (file: Entry) => (
    <TextPage entry={file} vault={vault as Vault} dark={false} vimMode={false} onSave={() => {}} />
  )
  const { host, rerender, unmount } = render(page(file))
  return { host, unmount, show: (file: Entry) => rerender(page(file)) }
}
/** Waits for the part that downloads on demand. */
async function until(check: () => unknown) {
  while (!check()) await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
}

it('shows a table with its name, and each new version of it in place', async () => {
  stored = 'Name,Price\nCoffee,3\n'
  const assetURL = async (id: string) => id
  const { host, show } = open(entry('Food/prices.csv'), { assetURL, editAsset: vi.fn() })
  await until(() => host.querySelector('.file-table'))
  expect(host.querySelector('.fr-actions')!.textContent).toBe('prices.csv · 2.0 KBDownload')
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
  const assetURL = (id: string) => there.then(() => id)
  const openAsset = () => there.then(() => ({ text: 'a = 1\n', changed() {}, close: async () => '' }))
  const table = open(entry('prices.csv'), { assetURL }).host
  const text = open(entry('settings.toml'), { openAsset }).host
  const wait = (host: HTMLElement) => host.querySelector('.loading.is-late')
  await until(() => wait(table) && wait(text))
  expect([wait(table)!.textContent, wait(text)!.textContent]).toEqual(['Opening…', 'Opening…'])
  arrive()
  await until(() => table.querySelector('.file-table') && text.querySelector('.cm-content'))
  expect([wait(table), wait(text)]).toEqual([null, null])
})

it('says why a table does not show', async () => {
  const assetURL = vi.fn().mockRejectedValue(new Error('This file is not on this device yet'))
  const { host } = open(entry('prices.csv'), { assetURL })
  await until(() => host.querySelector('.loading:not(.is-late)'))
  expect(host.textContent).toContain('This file is not on this device yet')
})

it('changes text, keeps its line ends and saves it when the page closes', async () => {
  const close = vi.fn(async () => 'hash')
  const changed = vi.fn()
  let page: AssetPage
  const openAsset = vi.fn(async (_: string, opened: AssetPage) => {
    page = opened
    return { text: 'a = 1\r\nb = 2\r\n', changed, close }
  })
  const { host, unmount } = open(entry('settings.toml'), { openAsset })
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
  expect(close).not.toHaveBeenCalled()
  unmount()
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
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
