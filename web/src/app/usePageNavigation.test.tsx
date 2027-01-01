// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Document, Entry } from '../api'
import type { EditorHandle } from '../editor/types'
import { onLeave } from '../lib/leaving'
import type { Vault } from '../sync/types'
import { renderHook } from '../ui/testing'
import { usePageNavigation } from './usePageNavigation'
import { keepState } from '../sync/appState'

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
  const state = {
    entries,
    doc: null as Document | null,
    offline: new Set<string>(),
    online: true,
    full: false,
  }
  const open = vi.fn(async (next: string | null) => {
    if (next === (state.doc?.id ?? null)) return
    if (state.full) throw new Error('Storage full')
    if (next && state.offline.has(next)) throw new Error('Note not downloaded on this device.')
    const entry = state.entries.find((e) => e.id === next)
    state.doc = entry ? { ...entry, text: '', threads: [] } : null
  })
  const view = () =>
    ({
      entries: state.entries,
      open,
      doc: state.doc,
      loading: false,
      online: state.online,
    }) as unknown as Vault
  return { state, open, view }
}

let vault: ReturnType<typeof fakeVault>
const onOpened = vi.fn()
const onChoose = vi.fn()
const refocus = vi.fn()
function navigation() {
  const { result, rerender, unmount } = renderHook(
    (vault: Vault) =>
      usePageNavigation({
        vault,
        editor: { current: null as EditorHandle | null },
        jumpTo: () => {},
        refocus,
        onOpened,
        onChoose,
      }),
    vault.view(),
  )
  // Lets the pending work finish and draws the vault as it is then.
  const settle = async () => {
    await act(() => new Promise<void>((done) => setTimeout(done)))
    rerender(vault.view())
    await act(() => new Promise<void>((done) => setTimeout(done)))
  }
  const back = async () => {
    const moved = new Promise((done) => window.addEventListener('popstate', done, { once: true }))
    await act(async () => {
      history.back()
      await moved
    })
    await settle()
  }
  const open = (id: string) => act(() => result.current.open(id))
  return { result, settle, back, open, unmount }
}

let stop: () => void
beforeEach(() => {
  localStorage.clear()
  onOpened.mockReset()
  onChoose.mockReset()
  refocus.mockReset()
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
  const { result, settle, back, open } = await start()
  expect(result.current.doc?.path).toBe('Alpha.md')
  await open(id(2))
  await settle()
  expect(location.pathname).toBe(address.beta)
  expect(result.current.doc?.path).toBe('Beta.md')
  await back()
  expect(location.pathname).toBe(address.alpha)
  expect(result.current.doc?.path).toBe('Alpha.md')
})

it('saves an open field of the note before Back opens another one', async () => {
  const { back, open } = await start()
  await open(id(2))
  const field = new AbortController()
  const opened: number[] = []
  const before = vault.open.mock.calls.length
  onLeave(() => opened.push(vault.open.mock.calls.length - before), field.signal)
  await back()
  field.abort()
  expect(opened).toEqual([0])
  expect(vault.open).toHaveBeenCalledTimes(before + 1)
})

it('starts with the page of the last visit', async () => {
  history.replaceState(null, '', '/')
  keepState('last', id(2))
  const { result } = await start()
  expect(result.current.doc?.path).toBe('Beta.md')
  expect(location.pathname).toBe(address.beta)
})

it.each(['gone', 'in the trash'])(
  'starts with the first note when the page of the last visit is %s',
  async (state) => {
    history.replaceState(null, '', '/')
    keepState('last', id(1))
    const [alpha, beta] = entries
    vault.state.entries = state === 'gone' ? [beta] : [{ ...alpha, deleted: true }, beta]
    const { result } = await start()
    expect(result.current.doc?.path).toBe('Beta.md')
    expect(location.pathname).toBe(address.beta)
  },
)

it('starts without a page when the one of the last visit was the last note', async () => {
  history.replaceState(null, '', '/')
  keepState('last', id(1))
  vault.state.entries = []
  const { result } = await start()
  expect(result.current.active).toBe('')
  expect(location.pathname).toBe('/')
})

it('still says that the page of an address is gone', async () => {
  vault.state.entries = [entries[1]]
  const { result } = await start()
  expect(result.current.active).toBe('alpha-bdrls1')
  expect(result.current.doc).toBeNull()
  expect(location.pathname).toBe(address.alpha)
})

it.each(['Back', 'a shortcut'])(
  'saves a field that has the focus before %s opens another note',
  async (way) => {
    const { settle, back, open } = await start()
    await open(id(2))
    await settle()
    const events: string[] = []
    const field = document.body.appendChild(document.createElement('input'))
    field.addEventListener('blur', () => events.push('saved'))
    field.focus()
    vault.open.mockImplementationOnce(async () => void events.push('opened'))
    await (way === 'Back' ? back() : open(id(1)))
    expect(events).toEqual(['saved', 'opened'])
  },
)

it('does not leave the old note under the address of one that cannot be opened', async () => {
  const { result, settle, back, open } = await start()
  await open(id(2))
  await settle()
  vault.state.offline.add(id(1))
  onOpened.mockReset()
  await back()
  expect(location.pathname).toBe(address.alpha)
  expect(result.current.doc).toBeNull()
  expect(result.current.item?.path).toBe('Alpha.md')
  expect(result.current.failed).toBe('Note not downloaded on this device.')
  expect(onOpened).toHaveBeenCalledTimes(1)
  // It opens on its own once it can be read.
  vault.state.online = false
  await settle()
  vault.state.offline.clear()
  vault.state.online = true
  await settle()
  await settle()
  expect(result.current.doc?.path).toBe('Alpha.md')
  expect(result.current.failed).toBe('')
})

it('keeps a note whose text cannot be saved, and its address', async () => {
  const { result, settle, back, open } = await start()
  await open(id(2))
  await settle()
  vault.state.full = true
  await back()
  expect(result.current.doc?.path).toBe('Beta.md')
  expect(result.current.active).toBe(id(2))
  expect(location.pathname).toBe(address.beta)
  expect(result.current.failed).toBe('')
})

it('asks which file an old address means instead of keeping the last note', async () => {
  const { result, settle, back, open } = await start()
  await open(id(2))
  await settle()
  // Its ID ends like the one of Alpha.
  const twin = { ...note(1, 'Twin.md'), id: '00000000-0000-4000-8000-000081bf1001' }
  vault.state.entries = [...entries, twin]
  await settle()
  await back()
  expect(onChoose.mock.calls).toEqual([
    [{ path: 'alpha-bdrls1', anchor: undefined, matches: [entries[0], twin] }],
  ])
  expect(result.current.doc).toBeNull()
})

it('keeps the open note when a link leads to one that cannot be opened', async () => {
  const { result, settle, open } = await start()
  vault.state.offline.add(id(2))
  await open(id(2))
  await settle()
  expect(location.pathname).toBe(address.alpha)
  expect(result.current.doc?.path).toBe('Alpha.md')
})

it('tells whether the page opened', async () => {
  const { result } = await start()
  vault.state.offline.add(id(2))
  await expect(result.current.open(id(2))).resolves.toBe(false)
  vault.state.offline.clear()
  const first = result.current.open(id(2))
  const second = result.current.open(id(1))
  await expect(Promise.all([first, second])).resolves.toEqual([false, true])
})

it('gives the focus back to a note that is open already, unless something else takes it', async () => {
  const { result } = await start()
  await act(() => result.current.open(id(1), { focus: false }))
  expect(refocus).not.toHaveBeenCalled()
  await act(() => result.current.open(id(1)))
  expect(refocus).toHaveBeenCalledOnce()
})

it('says where to go in a file, once for each time it is asked', async () => {
  const { result, settle, back, open } = await start()
  await act(() => result.current.open(id(2), { anchor: 'page=4', place: { words: 'the harbor' } }))
  await settle()
  expect(result.current.filePlace).toEqual({ page: 4, words: 'the harbor' })
  const before = result.current.filePlace
  await act(() => result.current.open(id(2), { anchor: 'page=4', place: { words: 'the harbor' } }))
  expect(result.current.filePlace).not.toBe(before)
  await open(id(1))
  expect(result.current.filePlace).toBeUndefined()
  // The address has the page, and nothing else.
  await back()
  await settle()
  expect(location.hash).toBe('#page%3D4')
  expect(result.current.filePlace).toEqual({ page: 4 })
  await act(() => result.current.open(id(2), { anchor: 'line=42', place: { words: 'the harbor' } }))
  expect(location.hash).toBe('#line%3D42')
  expect(result.current.filePlace).toEqual({ place: 'line 42', words: 'the harbor' })
})

it('gives a chat the page, and goes back and forth between it and a note', async () => {
  const { result, settle, back } = await start()
  await act(() => result.current.openChat({ id: 'c-1' }))
  await settle()
  expect(location.pathname).toBe('/chat/c-1')
  expect(result.current).toMatchObject({ chat: { id: 'c-1' }, doc: null, item: undefined, active: '' })
  expect(onOpened).toHaveBeenCalled()
  // Nothing opens a note on its own meanwhile.
  vault.state.online = false
  await settle()
  expect(result.current.doc).toBeNull()

  await back()
  await settle()
  expect(location.pathname).toBe(address.alpha)
  expect(result.current.chat).toBeUndefined()
  expect(result.current.doc?.path).toBe('Alpha.md')
  const moved = new Promise((done) => window.addEventListener('popstate', done, { once: true }))
  await act(async () => {
    history.forward()
    await moved
  })
  await settle()
  expect(result.current).toMatchObject({ chat: { id: 'c-1' }, doc: null })
})

it('gives the chat of a note the page, whose address names both', async () => {
  const { result, open, settle, back } = await start()
  await act(() => result.current.openChat({ id: 'c-1', documentId: id(1) }))
  await settle()
  expect(location.pathname + location.search).toBe(`/chat/c-1?note=${id(1)}`)
  expect(result.current).toMatchObject({ chat: { id: 'c-1', documentId: id(1) }, doc: null })
  // Another chat of the note in its place is no step in the history.
  const steps = history.length
  await act(() => result.current.openChat({ id: 'c-2', documentId: id(1) }, { instead: true }))
  await settle()
  expect(location.pathname).toBe('/chat/c-2')
  expect(history.length).toBe(steps)
  // Who opens a note leaves the chat, but not who only goes back to one.
  onOpened.mockClear()
  await open(id(2))
  expect(onOpened).toHaveBeenCalledWith(true)
  await back()
  await settle()
  expect(result.current.chat).toMatchObject({ id: 'c-2' })
  onOpened.mockClear()
  await back()
  await settle()
  expect(result.current.doc?.id).toBe(id(1))
  expect(onOpened).not.toHaveBeenCalledWith(true)
})

it('stays at the chat when the owner returns to it before a note has opened', async () => {
  const { result, settle, back } = await start()
  await act(() => result.current.openChat({ id: 'c-1' }))
  await settle()
  vault.open.mockImplementationOnce(() => new Promise(() => {}))
  await back()
  expect(location.pathname).toBe(address.alpha)
  await act(() => result.current.openChat({ id: 'c-1' }))
  await settle()
  expect(vault.open).toHaveBeenLastCalledWith(null)
  expect(location.pathname).toBe('/chat/c-1')
  expect(result.current).toMatchObject({ chat: { id: 'c-1' }, doc: null, active: '' })
})

it('starts with the chat of the address, and not with the note of the last visit', async () => {
  history.replaceState(null, '', '/chat/c-1')
  keepState('last', id(2))
  const { result, open, settle } = await start()
  expect(result.current).toMatchObject({ chat: { id: 'c-1' }, doc: null })
  expect(location.pathname).toBe('/chat/c-1')
  await open(id(2))
  await settle()
  expect(result.current).toMatchObject({ chat: undefined, active: id(2) })
})

it('stays at a note whose text cannot be saved instead of opening a chat', async () => {
  const { result, settle } = await start()
  vault.state.full = true
  expect(await act(() => result.current.openChat({ id: 'c-1' }))).toBe(false)
  await settle()
  expect(location.pathname).toBe(address.alpha)
  expect(result.current).toMatchObject({ chat: undefined, active: id(1) })
})

it('goes where a notification leads', async () => {
  const worker = new EventTarget()
  vi.stubGlobal('navigator', Object.create(navigator, { serviceWorker: { value: worker } }))
  const { result, open, settle, back } = navigation()
  await open(id(1))
  await settle()
  const tell = (data: unknown) => act(async () => worker.dispatchEvent(new MessageEvent('message', { data })))
  await tell({ type: 'CACHE_UPDATED' })
  await tell({ open: `/n/${id(2)}#chat-1` })
  await settle()
  expect(result.current.doc?.id).toBe(id(2))
  expect(location.pathname).toBe(address.beta)
  await tell({ open: '/chat/own' })
  await settle()
  expect(result.current.chat).toMatchObject({ id: 'own' })
  await back()
  expect(result.current.doc?.id).toBe(id(2))
  vi.unstubAllGlobals()
})

it('offers matching trashed notes when a link has no live target', async () => {
  const trashed = { ...note(3, 'Trips/Rome.md'), deleted: true, deletedAt: '2026-12-30T10:00:00Z' }
  vault.state.entries = [...entries, trashed]
  const { result } = await start()

  result.current.follow('Rome#Food', true)
  expect(onChoose).toHaveBeenLastCalledWith({
    path: 'Rome.md',
    anchor: 'Food',
    matches: [],
    trashed: [trashed],
  })

  // A link with neither live nor trashed matches still offers creating a note without trashed entries.
  result.current.follow('Florence', true)
  expect(onChoose).toHaveBeenLastCalledWith({
    path: 'Florence.md',
    anchor: '',
    matches: [],
  })

  // Once a live note matches, it opens directly instead of offering the trashed one.
  const live = note(4, 'Rome.md')
  vault.state.entries = [...entries, trashed, live]
  onChoose.mockClear()
  const { result: next } = await start()
  await act(async () => next.current.follow('Rome', true))
  expect(onChoose).not.toHaveBeenCalled()
  expect(vault.open).toHaveBeenCalledWith(id(4))
})
