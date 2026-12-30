// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import type { Entry } from '../../api'
import { redraw } from '../text/reveal'
import { openNote, settled } from '../testing/testNote'

vi.mock('../media/pdf', () => ({
  pdf: vi.fn((host: HTMLElement) => {
    host.classList.add('fr-pdf')
  }),
}))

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
  const note = await openNote(text, {
    entries,
    read: async (id: string) => ({ ...entry(id, 'note'), text: '![[a.py]]', threads: [] }),
    assetURL: async (id: string) => id,
    editAsset,
    onLink,
  })
  const host = note.view.dom
  await vi.waitUntil(() => host.querySelector('.fr-code, .file-table, .fr-pdf, [role="alert"], .fr-error'))
  return { ...note, host, editAsset, onLink, entries }
}

const labels = (tools: Element) => [...tools.children].map((button) => button.ariaLabel)

it('shows nothing but the code in a note, with its colors', async () => {
  const { host } = await open('Before\n\n![My script](a.py)\n')
  expect(host.querySelector('.fr-widget')!.textContent).toBe('def a(): pass\n')
  expect(host.querySelector('.fr-code .tok-keyword')!.textContent).toBe('def')
})

it('has everything else in its tools', async () => {
  const { host, text } = await open('Before\n\n![a](a.py)\n')
  const tools = host.querySelector('.fr-frame > .fr-block-tools')!
  expect(labels(tools)).toEqual(['Comment on file', 'Show as link', 'Expand file', 'Download', 'Show source'])
  const press = (label: string) => tools.querySelector<HTMLElement>(`[aria-label^="${label}"]`)!.click()
  press('Show as link')
  await settled()
  expect(text()).toBe('Before\n\n[a.py](a.py)\n')
})

it('has its own tools in another note', async () => {
  const { host } = await open('Before\n\n![[Other]]\n', [entry('Other.md', 'note')])
  expect(labels(host.querySelector('.fr-frame > .fr-block-tools')!)).toEqual([
    'Comment on embedded note',
    'Show as link',
    'Open original (Other)',
    'Show source',
  ])
  // What the other note says changes only there.
  const inside = [...host.querySelectorAll('.fr-note .fr-block-tools')]
  expect(inside.map(labels)).toEqual([['Open original (a.py)', 'Download']])
})

it.each([
  ['![[prices.csv]]', true],
  ['![a](a.py)', true],
  ['![[Other]]', true],
  ['![p](page.html)', false],
  ['![d](board.excalidraw)', false],
  ['![d](paper.pdf)', false],
  ['![p](one.png)', false],
  ['![s](tone.mp3)', false],
  ['![z](thing.zip)', false],
])(
  'has a line beside embedded notes, tables and text files, not beside framed files or media: %s',
  async (source, marked) => {
    const { host } = await open(`Before\n\n${source}\n\n![a](a.py)\n`, [
      entry('Other.md', 'note'),
      ...['page.html', 'board.excalidraw', 'paper.pdf', 'one.png', 'tone.mp3', 'thing.zip'].map((path) =>
        entry(path),
      ),
    ])
    expect(!!host.querySelector('.fr-widget')!.querySelector('.fr-preview')).toBe(marked)
  },
)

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
