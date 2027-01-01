// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { getHistory, type Entry, type Revision } from '../api'
import type { Vault } from '../sync/types'
import { renderFile } from '../editor/files/fileVersion'
import { render } from '../ui/testing'
import { Versions } from './Versions'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getHistory: vi.fn(),
}))
// How an old version is drawn has tests of its own.
vi.mock('../editor/render/render', () => ({ renderVersion: () => () => {} }))
// jsdom has no modal windows.
vi.mock('../ui/Modal', () => ({ Modal: ({ children }: { children: ReactNode }) => children }))
vi.mock('../editor/files/fileVersion', () => ({ renderFile: vi.fn(() => () => {}) }))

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
// jsdom has nothing to scroll or to move.
const scrollIntoView = vi.fn()
Element.prototype.scrollIntoView = scrollIntoView
Element.prototype.animate = vi.fn()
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

it('shows a version as a page, as its Markdown or compared, with one switch', async () => {
  const history = await open(version(2, 'one\ntwo\n'), version(1, 'one\n'))
  await history.choose(1)
  const on = () => previewHost.querySelector('[aria-label="Show"] [aria-pressed="true"]')!.textContent
  const shown = () => previewHost.querySelector('article > pre')?.textContent
  expect([on(), shown()]).toEqual(['Page', undefined])
  await history.press('Source')
  expect([on(), shown()]).toEqual(['Source', 'one\n'])
  await history.press('Compare')
  expect([on(), shown()]).toEqual(['Compare', 'one\ntwo\n'])
  // The one that is on stays on.
  await history.press('Compare')
  expect(on()).toBe('Compare')
  await history.press('Page')
  expect([on(), shown()]).toEqual(['Page', undefined])
})

it('has nothing to compare for the current version, and for a note with only one', async () => {
  const two = await open(version(2, 'one\ntwo\n'), version(1, 'one\n'))
  await two.choose(2)
  expect(two.button('Source')).toBeDefined()
  expect(two.button('Compare')).toBeUndefined()
  const one = await open(version(1, 'one\n'))
  expect(one.button('Compare')).toBeUndefined()
})

it('says that nothing used a file only where that moved it to the trash', async () => {
  const cleanup = { kind: 'asset', source: 'cleanup' } as const
  const back = { ...version(3, 'one'), ...cleanup }
  const gone = { ...version(2, 'one'), ...cleanup, deleted: true }
  await open(back, gone, version(1, 'one'))
  const notes = [...document.querySelectorAll('.history-save')].map((one) => one.children[1].textContent)
  expect(notes).toEqual(['Current', 'Not used in any note', ''])
})

it('says so when two texts differ too much to mark the changes', async () => {
  // Only lines that are in both texts have to be searched for.
  const history = await open(version(2, 'one\ntwo\n'), version(1, 'two\none\n'))
  // The comparison has a third of a second, which is over at once here.
  let now = 0
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000))
  await history.press('Compare')
  clock.mockRestore()
  expect(previewHost.querySelector('article p')?.textContent).toBe(
    'The two texts differ too much to mark the changes.',
  )
  expect(previewHost.querySelector('pre')!.textContent).toBe('two\none\n')
  expect(previewHost.querySelector('ins, del')).toBeNull()
})

/** Opens the history beside a note that has this many versions. They come two at a time. */
async function openBeside(saves: number) {
  const stored = { saves }
  vi.mocked(getHistory).mockImplementation(async (_id, before) => {
    const newest = before ? before - 1 : stored.saves
    return [newest, newest - 1].filter((revision) => revision > 0).map((n) => version(n, `${n}\n`))
  })
  const history = (revision: number) => {
    const item: Entry = { ...note, revision }
    const vault = { doc: { ...item, text: `${revision}\n`, threads: [] }, entries: [] } as unknown as Vault
    const props = { item, vault, close: () => {}, previewHost, dark: false }
    return <Versions {...props} onLink={() => {}} onTag={() => {}} />
  }
  const { rerender } = await act(async () => render(history(saves)))
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find((one) => one.textContent.trim() === name)
  const listed = () => [...document.querySelectorAll<HTMLElement>('.history-save small:last-child')]
  return {
    button,
    press: (name: string) => act(async () => button(name)!.click()),
    save: (saves: number) => act(async () => rerender(history((stored.saves = saves)))),
    listed,
    choose: (revision: number) =>
      act(async () =>
        listed()
          .find((one) => one.textContent === `v${revision}`)!
          .click(),
      ),
  }
}

it('keeps the older versions in the list when the note is saved, and after a look at one', async () => {
  const history = await openBeside(3)
  const versions = () => history.listed().map((one) => one.textContent)
  await history.press('Older versions')
  expect(versions()).toEqual(['v3', 'v2', 'v1'])
  await history.choose(1)
  await history.press('Back')
  expect(versions()).toEqual(['v3', 'v2', 'v1'])
  await history.save(4)
  expect(versions()).toEqual(['v4', 'v3', 'v2', 'v1'])
  expect(history.button('Older versions')).toBeUndefined()
})

it('starts the list again when versions would be missing in it', async () => {
  const history = await openBeside(3)
  await history.save(9)
  expect(history.listed().map((one) => one.textContent)).toEqual(['v9', 'v8'])
  expect(history.button('Older versions')).toBeDefined()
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

it('enables Restore on the current revision of a file with local pending edits', async () => {
  const history = await openFile(file, async () => 'local edit\n', fileVersion(3, { text: 'server\n' }))
  expect(history.button('Restore')!.disabled).toBe(false)
})
