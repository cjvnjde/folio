// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Revision } from '../../api'
import { saveFile } from '../../lib/saveFile'
import { renderFile } from './fileVersion'
import { settled } from '../testing/testNote'

vi.mock('../../lib/saveFile', () => ({ saveFile: vi.fn() }))

const url = '/api/assets/f?revision=1'
const version = (path: string): Revision => ({
  id: 'f',
  path,
  kind: 'asset',
  revision: 1,
  size: 20,
  hash: '1',
  at: '2026-12-24T10:00:00Z',
  source: 'browser',
  actor: 'me',
})
let stored: BodyInit
let leave: () => void
beforeEach(() => {
  stored = ''
  vi.stubGlobal('fetch', async (from: string) => new Response(from === url ? stored : '', { status: 200 }))
})
afterEach(() => leave())

async function show(path: string, more: { text?: string; other?: boolean } = {}) {
  const host = document.createElement('div')
  document.body.replaceChildren(host)
  leave = renderFile(host, { row: version(path), url, ...more })
  await settled()
  const buttons = [...host.querySelectorAll('button')]
  return { host, buttons, download: () => buttons.find((one) => one.textContent === 'Download')!.click() }
}

it('shows an old version of a table, which can only be read', async () => {
  const { host, buttons, download } = await show('Prices.csv', { text: 'Name,Price\nCoffee,3\n' })
  await vi.waitUntil(() => host.querySelector('.file-table-cell'))
  expect([...host.querySelectorAll('.file-table-cell')].map((cell) => cell.textContent)).toEqual([
    'Coffee',
    '3',
  ])
  expect(host.querySelector('.is-editable')).toBeNull()
  expect(buttons.map((one) => one.textContent)).toEqual(['Download'])
  download()
  expect(saveFile).toHaveBeenLastCalledWith('Prices.csv', url + '&download=1')
})

it('shows code with its colors, and downloads the text that lost against another device', async () => {
  const { host, download } = await show('a.py', { text: 'def a(): pass\n', other: true })
  await vi.waitUntil(() => host.querySelector('.tok-keyword'))
  expect(host.querySelector('.fr-filename')!.textContent).toBe('a.py')
  download()
  const [name, content] = vi.mocked(saveFile).mock.lastCall!
  expect([name, (content as Blob).size]).toEqual(['a.py', 14])
})

it('says when a version is no text that can be read', async () => {
  stored = new Uint8Array([97, 0xe9])
  const { host } = await show('Prices.csv')
  await vi.waitUntil(() => host.querySelector('.fr-projection')!.childElementCount)
  expect(host.textContent).toContain('not in UTF-8')
})

it('shows a picture of that time, and offers other files for download', async () => {
  const picture = await show('Photo.png')
  await vi.waitUntil(() => picture.host.querySelector('img'))
  expect(picture.host.querySelector('img')!.getAttribute('src')).toBe(url)
  leave()
  const { host, download } = await show('Plan.zip')
  expect(host.textContent).toBe('Plan.zip · 20 BDownload')
  download()
  expect(saveFile).toHaveBeenLastCalledWith('Plan.zip', url + '&download=1')
})
