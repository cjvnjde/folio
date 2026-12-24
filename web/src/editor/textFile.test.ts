// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import { redraw } from './reveal'
import { openNote, settled } from './testNote'

const entry = (path: string, kind: Entry['kind'] = 'asset'): Entry => ({
  id: path,
  path,
  kind,
  revision: 1,
  size: 20,
  hash: '1',
})
let files: Record<string, string>
beforeEach(() => {
  files = { 'prices.csv': 'Name,Price\nCoffee,3\n', 'a.py': 'def a(): pass\n' }
  vi.stubGlobal('fetch', async (url: string) =>
    url in files ? new Response(files[url]) : new Response('', { status: 404 }),
  )
})

async function open(text: string, more: Entry[] = []) {
  const entries = [...Object.keys(files).map((path) => entry(path)), ...more]
  const editAsset = vi.fn(async (id: string, change: (text: string) => Promise<string>) => {
    files[id] = await change(files[id])
  })
  const onLink = vi.fn()
  const note = await openNote(text, { entries, assetURL: async (id: string) => id, editAsset, onLink })
  const host = note.view.dom
  await vi.waitUntil(() => host.querySelector('.fr-code, .file-table, [role="alert"], .fr-error'))
  return { ...note, host, editAsset, onLink, entries }
}

it('shows code in a note with its name, its colors and a way to its page', async () => {
  const { host, onLink } = await open('Before\n\n![[a.py]]\n')
  expect(host.querySelector('.fr-note strong')!.textContent).toBe('a.py')
  expect(host.querySelector('.fr-code .tok-keyword')!.textContent).toBe('def')
  const button = host.querySelector<HTMLElement>('.fr-note .fr-action')!
  expect(button.textContent).toBe('Open original')
  button.click()
  expect(onLink).toHaveBeenCalledOnce()
})

it('uses the words that the note has for a file as its title', async () => {
  const { host } = await open('Before\n\n![My script](a.py)\n')
  expect(host.querySelector('.fr-note strong')!.textContent).toBe('My script')
})

it('changes a table in the note without drawing it again', async () => {
  const { host, editAsset, entries, update, view, text } = await open('Before\n\n![[prices.csv]]\n')
  const table = host.querySelector('.file-table')!
  const cells = () => [...table.querySelectorAll('.file-table-cell')].map((cell) => cell.textContent)
  expect(cells()).toEqual(['Coffee', '3'])

  const cell = table.querySelector<HTMLElement>('.file-table-cell')!
  cell.click()
  await vi.waitUntil(() => table.querySelector('textarea'))
  const press = async (key: string) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    document.activeElement!.dispatchEvent(event)
    await settled()
  }
  await press('Escape')
  await press('Delete')
  await vi.waitUntil(() => editAsset.mock.calls.length)
  await settled()
  expect(files['prices.csv']).toBe('Name,Price\n,3\n')
  // The note itself says nothing else now.
  expect(text()).toBe('Before\n\n![[prices.csv]]\n')

  files['prices.csv'] = 'Name,Price\nTea,4\n'
  update({ entries: entries.map((file) => ({ ...file, hash: '2', revision: 2 })) })
  view.dispatch({ effects: redraw.of(null) })
  await vi.waitFor(() => expect(cells()).toEqual(['Tea', '4']))
  expect(host.querySelector('.file-table')).toBe(table)
})

it('says why a file does not show', async () => {
  const { host } = await open('Before\n\n![[gone.csv]]\n', [entry('gone.csv')])
  expect(host.textContent).toContain('This file is unavailable.')
})
