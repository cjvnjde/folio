// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Document, Entry } from '../api'
import type { EditorHandle } from '../editor/types'
import type { Vault } from '../sync/types'
import { renderHook } from '../ui/testing'
import { usePageNavigation } from './usePageNavigation'

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const note = (n: number, path: string): Entry => ({
  id: id(n),
  path,
  kind: 'note',
  revision: 1,
  size: 1,
  hash: '',
})
const entries = [note(1, 'Alpha.md'), note(2, 'Beta.md')]
const address = { alpha: '/n/alpha-bdrls1', beta: '/n/beta-bdrls2' }

// The open note and the ways it can fail, like the vault has them.
function fakeVault() {
  const state = { doc: null as Document | null, offline: new Set<string>(), full: false }
  const open = vi.fn(async (next: string | null) => {
    if (next === (state.doc?.id ?? null)) return
    if (state.full) throw new Error('Storage full')
    if (next && state.offline.has(next)) throw new Error('Note not downloaded on this device.')
    const entry = entries.find((e) => e.id === next)
    state.doc = entry ? { ...entry, text: '', threads: [] } : null
  })
  const view = () => ({ entries, open, doc: state.doc, loading: false, online: true }) as unknown as Vault
  return { state, open, view }
}

let vault: ReturnType<typeof fakeVault>
const onOpened = vi.fn()
const onChoose = vi.fn()
function navigation() {
  const { result, rerender, unmount } = renderHook(
    (vault: Vault) =>
      usePageNavigation({
        vault,
        storageKey: 'test.',
        editor: { current: null as EditorHandle | null },
        jumpTo: () => {},
        refocus: () => {},
        onOpened,
        onChoose,
      }),
    vault.view(),
  )
  // Lets the pending work finish and draws the vault as it is then.
  const settle = async () => {
    await act(async () => void (await new Promise((done) => setTimeout(done))))
    rerender(vault.view())
    await act(async () => void (await new Promise((done) => setTimeout(done))))
  }
  const back = async () => {
    const moved = new Promise((done) => window.addEventListener('popstate', done, { once: true }))
    history.back()
    await moved
    await settle()
  }
  return { result, settle, back, unmount }
}

let stop: () => void
beforeEach(() => {
  localStorage.clear()
  onOpened.mockReset()
  onChoose.mockReset()
  history.replaceState(null, '', address.alpha)
  vault = fakeVault()
})
afterEach(() => {
  stop()
  document.body.innerHTML = ''
})

async function start() {
  const page = navigation()
  stop = page.unmount
  await page.settle()
  return page
}

it('opens the page of the address and gives each page its own', async () => {
  const { result, settle, back } = await start()
  expect(result.current.doc?.path).toBe('Alpha.md')
  await result.current.open(id(2))
  await settle()
  expect(location.pathname).toBe(address.beta)
  expect(result.current.doc?.path).toBe('Beta.md')
  await back()
  expect(location.pathname).toBe(address.alpha)
  expect(result.current.doc?.path).toBe('Alpha.md')
})

it('saves a field that has the focus before Back opens another note', async () => {
  const { result, settle, back } = await start()
  await result.current.open(id(2))
  await settle()
  const events: string[] = []
  const field = document.body.appendChild(document.createElement('input'))
  field.addEventListener('blur', () => events.push('saved'))
  field.focus()
  vault.open.mockImplementationOnce(async () => void events.push('opened'))
  await back()
  expect(events).toEqual(['saved', 'opened'])
})
