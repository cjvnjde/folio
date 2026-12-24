// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { getHistory, type Entry, type Revision } from '../api'
import type { Vault } from '../sync/types'
import { renderFile } from '../editor/fileVersion'
import { render } from '../ui/testing'
import { Versions } from './Versions'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getHistory: vi.fn(),
}))
// How an old version is drawn has tests of its own.
vi.mock('../editor/render', () => ({ renderVersion: () => () => {} }))
// jsdom has no modal windows.
vi.mock('../ui/Modal', () => ({ Modal: ({ children }: { children: ReactNode }) => children }))
vi.mock('../editor/fileVersion', () => ({ renderFile: vi.fn(() => () => {}) }))

const at = '2026-12-24T10:00:00Z'
const note: Entry = { id: 'n', path: 'Plan.md', kind: 'note', revision: 1, size: 1, hash: 'h' }
const version = (revision: number, text: string): Revision => ({
  ...note,
  revision,
  text,
  at,
  source: 'browser',
  actor: 'me',
})

const previewHost = document.createElement('div')
// jsdom has nothing to scroll.
const scrollIntoView = vi.fn()
Element.prototype.scrollIntoView = scrollIntoView
beforeEach(() => {
  scrollIntoView.mockClear()
  document.body.replaceChildren(previewHost)
})

/** Opens the history of a note that has these versions, the last one first. */
async function open(...rows: Revision[]) {
  vi.mocked(getHistory).mockResolvedValue(rows)
  const item: Entry = { ...note, revision: rows[0].revision }
  const restore = vi.fn(async () => {})
  const vault = { doc: { ...item, text: rows[0].text, threads: [] }, entries: [], restore }
  const props = { item, vault: vault as unknown as Vault, close: vi.fn(), previewHost, dark: false }
  await act(async () => render(<Versions {...props} onLink={() => {}} onTag={() => {}} />))
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find((one) => one.textContent.trim() === name)
  return {
    restore,
    button,
    press: (name: string) => act(async () => button(name)!.click()),
    choose: (revision: number) =>
      act(async () =>
        [...document.querySelectorAll<HTMLElement>('.history-save')]
          .find((one) => one.textContent.endsWith(`v${revision}`))!
          .click(),
      ),
  }
}

it('compares the note with a version that differs from it', async () => {
  const history = await open(version(2, 'one\ntwo\n'), version(1, 'one\n'))
  await history.press('Compare')
  expect(previewHost.querySelector('strong')!.textContent).toBe('v1')
  expect(previewHost.querySelector('del')!.textContent).toBe('two\n')
  expect(scrollIntoView.mock.contexts).toEqual([previewHost.querySelector('del')])
  await history.press('Restore')
  expect(history.restore).toHaveBeenCalledWith('n', expect.objectContaining({ revision: 1 }))
})

it('has nothing to compare for the current version, and for a note with only one', async () => {
  const two = await open(version(2, 'one\ntwo\n'), version(1, 'one\n'))
  await two.choose(2)
  expect(two.button('Source')).toBeDefined()
  expect(two.button('Compare')).toBeUndefined()
  const one = await open(version(1, 'one\n'))
  expect(one.button('Compare')).toBeUndefined()
})

const file: Entry = { id: 'f', path: 'Trails.csv', kind: 'asset', revision: 3, size: 9, hash: 'h' }
const fileVersion = (revision: number, more: Partial<Revision>): Revision => ({
  ...file,
  revision,
  at,
  source: 'browser',
  actor: 'me',
  ...more,
})

/** Opens the history of a file, which is a window over its page. */
async function openFile(item: Entry, now: () => Promise<string>, ...rows: Revision[]) {
  vi.mocked(getHistory).mockResolvedValue(rows)
  const actions = {
    restore: vi.fn(async () => {}),
    editAsset: vi.fn(async (_id: string, _change: (text: string) => Promise<string>) => {}),
    flush: vi.fn(async () => {}),
    readAsset: vi.fn(now),
  }
  const props = { item, vault: { ...actions, entries: [] } as unknown as Vault, close: vi.fn(), dark: false }
  await act(async () => render(<Versions {...props} onLink={() => {}} onTag={() => {}} />))
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find((one) => one.textContent.trim() === name)
  return {
    ...actions,
    close: props.close,
    button,
    press: (name: string) => act(async () => button(name)!.click()),
    choose: (revision: number) =>
      act(async () =>
        [...document.querySelectorAll<HTMLElement>('.history-save')]
          .find((one) => one.textContent.endsWith(`v${revision}`))!
          .click(),
      ),
  }
}

it('shows each version of a text file, and compares it with what the file says now', async () => {
  const history = await openFile(
    file,
    async () => 'a,b\n1,3\n4,5\n',
    fileVersion(3, { text: 'a,b\n1,3\n' }),
    fileVersion(2, { size: 2 }),
    fileVersion(1, { text: 'a,b\n1,2\n' }),
  )
  await history.choose(1)
  const shown = vi.mocked(renderFile).mock.lastCall![1]
  expect(shown).toMatchObject({ url: '/api/assets/f?revision=1', text: 'a,b\n1,2\n', other: false })
  await history.press('Compare')
  expect([...document.querySelectorAll('pre :is(ins, del)')].map((one) => one.textContent)).toEqual([
    '1,3\n4,5\n',
    '1,2\n',
  ])
  await history.press('Restore')
  expect(history.restore).toHaveBeenCalledWith('f', expect.objectContaining({ revision: 1 }))
  // It is not in UTF-8, and only the view of it can tell that.
  await history.choose(2)
  expect(vi.mocked(renderFile).mock.lastCall![1].text).toBeUndefined()
  expect(history.button('Compare')).toBeUndefined()
})

it('has nothing to compare for a picture', async () => {
  const picture = { ...file, path: 'Photo.png' }
  const rows = [3, 1].map((revision) => fileVersion(revision, { path: 'Photo.png' }))
  const history = await openFile(picture, async () => '', ...rows)
  await history.choose(1)
  expect(vi.mocked(renderFile).mock.lastCall![1].url).toBe('/api/assets/f?revision=1')
  expect(history.readAsset).not.toHaveBeenCalled()
  expect(history.button('Compare')).toBeUndefined()
  expect(history.button('Restore')!.disabled).toBe(false)
})

it('brings back the text of a file that lost against another device', async () => {
  const history = await openFile(
    file,
    async () => 'one\n',
    fileVersion(3, { text: 'one\n', alternative: 'two\n', merge: 'combined both edits' }),
  )
  await act(async () => document.querySelector<HTMLElement>('.history-preview input')!.click())
  expect(vi.mocked(renderFile).mock.lastCall![1]).toMatchObject({ text: 'two\n', other: true })
  await history.press('Restore')
  const [id, change] = history.editAsset.mock.lastCall!
  expect([id, await change('one\n')]).toEqual(['f', 'two\n'])
  expect(history.close).toHaveBeenCalled()
})
