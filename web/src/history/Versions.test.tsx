// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { getHistory, type Entry, type Revision } from '../api'
import type { Vault } from '../sync/types'
import { render } from '../ui/testing'
import { Versions } from './Versions'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getHistory: vi.fn(),
}))
// How an old version is drawn has tests of its own.
vi.mock('../editor/render', () => ({ renderVersion: () => () => {} }))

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
beforeEach(() => {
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
