// @vitest-environment jsdom
import { act, createRef, useState, type ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Document, Entry } from '../api'
import type { Session } from '../session/session'
import type { Vault } from '../sync/types'
import { render, type } from '../ui/testing'
import { giveDialogs } from '../ui/testingDom'
import { notify } from '../ui/Toasts'
import Navigation from './Navigation'
import type { NavigationHandle, NavigationProps } from './types'
import { keepState, readState } from '../sync/appState'
import { useHidden } from '../sync/hidden'
import { usePins } from '../sync/pins'
import { fromDevice } from '../sync/testing'

vi.mock('../ui/Toasts', () => ({ notify: vi.fn() }))
const drawn = vi.hoisted(() => vi.fn())
vi.mock('./TreeRow', async (actual) => {
  const { TreeRow } = await actual<typeof import('./TreeRow')>()
  return {
    TreeRow: {
      ...TreeRow,
      type(props: ComponentProps<typeof TreeRow>) {
        drawn(props.entry.path)
        return TreeRow.type(props)
      },
    },
  }
})

const note = (path: string): Entry => ({ id: path, path, kind: 'note', revision: 1, size: 1, hash: '' })
const session = { vaultId: 'v', ownerId: 'o', deviceId: 'd', vaultName: 'Notes', assets: '' } as Session
const calls = {
  create: vi.fn<Vault['create']>(async (path) => note(path)),
  move: vi.fn<Vault['move']>(async () => {}),
  read: vi.fn(),
  assetURL: vi.fn(),
}
const vault = {
  ...calls,
  entries: [note('A.md')],
  status: 'Synced',
  pending: 0,
  online: true,
} as unknown as Vault

// The sidebar, with what is hidden and pinned as the app keeps it.
function Sidebar(props: Omit<ComponentProps<typeof Navigation>, 'hiding' | 'pins'>) {
  const { entries } = props.vault
  return <Navigation {...props} hiding={useHidden(entries)} pins={usePins(entries)} />
}
const navigation = (
  vault: Vault,
  props: Partial<Pick<NavigationProps, 'active' | 'latest' | 'onOpen' | 'chats' | 'ref'>> = {},
) => (
  <Sidebar
    ref={props.ref}
    session={session}
    vault={vault}
    recent={[]}
    latest={props.latest ?? []}
    active={props.active ?? 'A.md'}
    onOpen={(...args) => props.onOpen?.(...args)}
    onCreated={() => {}}
    onDropNote={() => {}}
    onShowTree={() => {}}
    onClose={() => {}}
    onError={() => {}}
    chats={props.chats}
  />
)
const button = (host: HTMLElement, name: string) =>
  [...host.querySelectorAll<HTMLElement>('button')].find((el) => (el.ariaLabel ?? el.textContent) === name)!

// Chooses something from the menu of a row.
async function choose(row: HTMLElement, name: string) {
  await act(async () => {
    row.dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  const item = items.find(({ textContent }) => textContent.trim() === name)
  expect(item, items.map(({ textContent }) => textContent).join()).toBeDefined()
  await act(async () => item!.click())
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('CSS', { escape: (text: string) => text })
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  Element.prototype.scrollIntoView = () => {}
  localStorage.clear()
  drawn.mockReset()
})
afterEach(() => vi.unstubAllGlobals())

it('leaves the tree alone while a note is being written', () => {
  const { rerender, unmount } = render(navigation(vault))
  drawn.mockClear()
  // Every keystroke gives the app a new view of the vault.
  rerender(navigation({ ...vault, status: 'Saving locally', pending: 1 }))
  expect(drawn).not.toHaveBeenCalled()
  rerender(navigation({ ...vault, entries: [note('A.md'), note('B.md')] }))
  expect(drawn).toHaveBeenCalledWith('B.md')
  unmount()
})

it('draws only the rows that change', () => {
  const entries = ['A.md', 'B.md', 'C.md', 'D.md'].map(note)
  const { host, rerender, unmount } = render(navigation({ ...vault, entries }))
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-entry="${id}"]`)!
  const rows = () => {
    const paths = drawn.mock.calls.map(([path]) => path)
    drawn.mockClear()
    return [...new Set(paths)].join()
  }
  act(() => row('B.md').focus())
  rows()
  // The next row takes the place of this one in the tab order.
  act(() => {
    row('B.md').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  })
  expect(document.activeElement).toBe(row('C.md'))
  expect(rows()).toBe('B.md,C.md')
  // The open note was saved.
  rerender(navigation({ ...vault, entries: [{ ...entries[0], revision: 2 }, ...entries.slice(1)] }))
  expect(rows()).toBe('A.md')
  act(() => {
    row('D.md').dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))
  })
  expect(rows()).toBe('A.md,D.md')
  unmount()
})

it('moves a note that is dragged onto a folder', async () => {
  const folder: Entry = { ...note('Plans'), kind: 'folder' }
  const entries = [folder, note('A.md'), note('B.md')]
  const { host, unmount } = render(navigation({ ...vault, entries }))
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-entry="${id}"]`)!
  const said = () => document.querySelector('[aria-live]')!.textContent
  let under = row('B.md')
  document.elementFromPoint = () => under
  const point = (target: EventTarget, type: string, clientX: number) =>
    act(async () => {
      target.dispatchEvent(
        new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, clientX, clientY: 5 }),
      )
    })
  await point(under, 'pointerdown', 5)
  await point(document, 'pointermove', 40)
  expect(row('B.md').dataset.dragging).toBe('true')
  expect(row('A.md').dataset.dragging).toBeUndefined()
  under = row('Plans')
  await point(document, 'pointermove', 60)
  expect(under.dataset.target).toBe('true')
  expect(said()).toBe('Draggable item B.md was moved over droppable area Plans.')
  await point(document, 'pointerup', 60)
  expect(calls.move.mock.calls).toEqual([['B.md', 'Plans/B.md']])
  expect(said()).toBe('Draggable item B.md was dropped over droppable area Plans')
  expect(row('B.md').dataset.dragging).toBeUndefined()
  unmount()
  // The end of a drag still holds back the click that follows it for a moment.
  await new Promise((resolve) => setTimeout(resolve, 60))
})

// The entries of the menu of a row.
async function menuOf(row: HTMLElement) {
  await act(async () => {
    row.dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(items[0].textContent.trim()).toBe('New note')
  return (name: string) => items.find((item) => item.textContent.trim() === name)
}

it('makes a project of a folder that is none yet', async () => {
  const folder = (path: string): Entry => ({ ...note(path), kind: 'folder' })
  const entries = [folder('Thesis'), folder('Trips'), folder('Templates'), note('Trips/🧳 Project.md')]
  const { host } = render(navigation({ ...vault, entries }))
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-entry="${id}"]`)!
  expect(row('Trips').querySelector('.fn-glyph')!.textContent).toBe('🧳')
  const make = async (id: string) => (await menuOf(row(id)))('Make a project')
  expect(await make('Trips')).toBeUndefined()
  expect(await make('Templates')).toBeUndefined()
  const item = await make('Thesis')
  await act(async () => item!.click())
  expect(calls.create).toHaveBeenLastCalledWith('Thesis/Project.md', 'note', '')
})

it('opens and removes a project note from its folder, which is marked while the note is open', async () => {
  const project = note('Trips/🧳 Project.md')
  const folder: Entry = { ...note('Trips'), kind: 'folder' }
  const entries = [folder, project, note('Trips/Plan.md'), note('A.md')]
  const onOpen = vi.fn()
  const trash = vi.fn(async () => {})
  const ref = createRef<NavigationHandle>()
  const shown = (active: string) => navigation({ ...vault, entries, trash }, { active, onOpen, ref })
  const { host, rerender, unmount } = render(shown('A.md'))
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-entry="${id}"]`)
  act(() => button(host, 'Project note of Trips').click())
  expect(onOpen.mock.calls).toEqual([[project.id]])
  // The folder does not open for it, also when the note is looked for.
  rerender(shown(project.id))
  act(() => ref.current!.reveal(project.path))
  expect(document.activeElement).toBe(row('Trips'))
  expect(row('Trips')!.getAttribute('aria-selected')).toBe('true')
  expect(row('Trips/Plan.md')).toBeNull()
  act(() => row('Trips')!.click())
  expect(row('Trips/Plan.md')).not.toBeNull()
  expect(row(project.id)).toBeNull()
  await act(async () => (await menuOf(row('Trips')!))('Open project note')!.click())
  expect(onOpen).toHaveBeenCalledTimes(2)
  await act(async () => (await menuOf(row('Trips')!))('Remove project note')!.click())
  expect(trash.mock.calls).toEqual([[project.id]])
  unmount()
})

describe('what a note or folder is for', () => {
  const texts: Record<string, string> = {
    'Trips/Project.md': 'All trips by train. Two places at most.',
    'Pilot.md': '---\ndescription: Only kept for the method\n---\n\nBoots.',
    'A.md': 'Boots.',
  }
  const entries = [{ ...note('Trips'), kind: 'folder' as const }, ...Object.keys(texts).map(note)]
  const read = vi.fn(async (id: string) => ({ ...note(id), text: texts[id] }) as Document)
  const open = () => render(navigation({ ...vault, entries, read })).host
  const row = (host: HTMLElement, id: string) => host.querySelector<HTMLElement>(`[data-entry="${id}"]`)!
  const point = (target: Element, type: string, pointerType: string, x = 0) =>
    act(async () => {
      target.dispatchEvent(
        Object.assign(new MouseEvent(type, { bubbles: true, clientX: x }), { pointerType }),
      )
      await vi.advanceTimersByTimeAsync(500)
    })
  const card = () => document.querySelector('[role="tooltip"][data-open]')?.textContent

  beforeEach(() => {
    vi.useFakeTimers()
    read.mockClear()
  })
  afterEach(() => void vi.useRealTimers())

  it('shows beside its row while the mouse rests there', async () => {
    const host = open()
    const trips = row(host, 'Trips')
    await point(trips, 'pointermove', 'mouse')
    expect(card()).toBe('All trips by train.')
    // The path would cover it.
    expect(trips.title).toBe('')
    await point(row(host, 'Pilot.md'), 'pointermove', 'mouse', 20)
    expect(card()).toBe('Only kept for the method')
    expect(trips.title).toBe('Trips')
    await point(row(host, 'A.md'), 'pointermove', 'mouse', 40)
    expect(card()).toBeUndefined()
    expect(row(host, 'A.md').title).toBe('A.md')
  })

  it('leaves the buttons in a row alone', async () => {
    await point(button(open(), 'New note in Trips'), 'pointermove', 'mouse')
    expect(read).not.toHaveBeenCalled()
  })

  it('shows nothing when the note comes too late or cannot be read', async () => {
    const host = open()
    let answer = (_: Document) => {}
    read.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    await point(row(host, 'Pilot.md'), 'pointermove', 'mouse')
    act(() => void document.dispatchEvent(new Event('wheel')))
    await act(async () => answer({ ...note('Pilot.md'), text: texts['Pilot.md'] } as Document))
    expect(card()).toBeUndefined()
    read.mockRejectedValueOnce(new Error('Note not downloaded on this device.'))
    await point(row(host, 'Pilot.md'), 'pointermove', 'mouse', 20)
    expect(card()).toBeUndefined()
  })

  it('is at the top of the menu on a touchscreen', async () => {
    const host = open()
    const menu = async (id: string, pointerType: string) => {
      await point(row(host, id), 'pointerdown', pointerType)
      await act(async () => {
        row(host, id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
        await vi.advanceTimersByTimeAsync(500)
      })
      const line = document.querySelector('.menu p')?.textContent
      await act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        await vi.advanceTimersByTimeAsync(500)
      })
      return line
    }
    expect(await menu('Trips', 'touch')).toBe('All trips by train.')
    expect(await menu('A.md', 'touch')).toBeUndefined()
    // With a mouse, there is the card.
    expect(await menu('Trips', 'mouse')).toBeUndefined()
  })
})

it('uses the latest callbacks and files from a tree that was not drawn again', async () => {
  const before = vi.fn(),
    after = vi.fn()
  const { host, rerender, unmount } = render(navigation(vault, { onOpen: before }))
  rerender(navigation(vault, { onOpen: after }))
  act(() => host.querySelector<HTMLElement>('[data-entry="A.md"]')!.click())
  expect(before).not.toHaveBeenCalled()
  expect(after).toHaveBeenCalledWith('A.md')
  rerender(navigation({ ...vault, entries: [note('A.md'), note('Untitled.md')] }))
  await act(async () => button(host, 'New note').click())
  expect(calls.create).toHaveBeenCalledWith('Untitled (2).md', 'note', '')
  unmount()
})

it('shows the folder around a file that has no row, and lets that folder close again', () => {
  const folder = (path: string): Entry => ({ ...note(path), kind: 'folder' })
  const picture: Entry = { ...note('Trips/assets/map.png'), kind: 'asset' }
  // A folder with nothing but attachments is not in the tree either.
  const entries = [note('A.md'), folder('Trips'), note('Trips/Plan.md'), folder('Trips/assets'), picture]
  const ref = createRef<NavigationHandle>()
  const { host, unmount } = render(navigation({ ...vault, entries }, { ref }))
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-entry="${id}"]`)
  act(() => ref.current!.reveal(picture.path))
  expect(row('Trips/Plan.md')).not.toBeNull()
  expect(document.activeElement).toBe(row('Trips'))
  act(() => row('Trips')!.click())
  expect(row('Trips/Plan.md')).toBeNull()
  unmount()
})

it('saves a new name when the row is left, not after Escape', async () => {
  const { host, unmount } = render(navigation(vault))
  const row = () => host.querySelector<HTMLElement>('[data-entry="A.md"]')!
  const press = (target: Element, key: string) =>
    act(async () => void target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
  const rename = async (name: string) => {
    await press(row(), 'F2')
    const input = host.querySelector<HTMLInputElement>('[aria-label="Rename"]')!
    type(input, name)
    return input
  }
  calls.move.mockClear()
  await press(await rename('B'), 'Escape')
  expect(calls.move).not.toHaveBeenCalled()
  const input = await rename('C')
  await act(async () => input.blur())
  expect(calls.move).toHaveBeenCalledWith('A.md', 'C.md')
  expect(host.querySelector('[aria-label="Rename"]')).toBeNull()
  unmount()
})

it('shows either the files or the chats, and remembers which', async () => {
  const chats = {
    active: '',
    news: ['c'],
    create: vi.fn(),
    createInFolder: vi.fn(),
    open: vi.fn(),
    remove: vi.fn(),
  }
  const offline = { ...vault, online: false }
  const ref = createRef<NavigationHandle>()
  let { host, unmount } = render(navigation(offline, { chats: { ...chats, active: 'c' }, ref }))
  // The open chat is no news.
  expect(host.querySelector('[aria-label="New answer"]')).toBeNull()
  expect(host.querySelector('[role="tab"][aria-label="Chats"]')?.getAttribute('title')).toBe('Chats')
  unmount()
  ;({ host, unmount } = render(navigation(offline, { chats, ref })))
  const shown = () => host.querySelector('[role="tabpanel"]:not([inert])')!.textContent
  const tab = (name: string) =>
    [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) => el.textContent === name)!
  expect(shown()).toContain('A')
  expect(tab('Files').querySelector('svg[aria-hidden="true"]')).not.toBeNull()
  expect(tab('Files').querySelector('.fn-tab-label')?.textContent).toBe('Files')
  expect(tab('Files').getAttribute('aria-label')).toBe('Files')
  expect(tab('Files').getAttribute('title')).toBe('Files')
  expect(tab('Chats').querySelector('svg[aria-hidden="true"]')).not.toBeNull()
  expect(tab('Chats').querySelector('.fn-tab-label')?.textContent).toBe('Chats')
  expect(tab('Chats').getAttribute('aria-label')).toBe('Chats · New answer')
  expect(tab('Chats').getAttribute('title')).toBe('Chats · New answer')
  expect(tab('Chats').querySelector('[aria-label="New answer"]')).not.toBeNull()
  await act(async () => tab('Chats').click())
  expect(tab('Chats').getAttribute('aria-label')).toBe('Chats')
  expect(tab('Chats').getAttribute('title')).toBe('Chats')
  expect(shown()).toBe('Chats need a connection')
  await act(async () => button(host, 'New chat').click())
  expect(chats.create).toHaveBeenCalledOnce()
  unmount()

  ;({ host, unmount } = render(navigation(offline, { chats, ref })))
  expect(shown()).toBe('Chats need a connection')
  // A file can only be shown among the files.
  await act(async () => ref.current!.reveal('A.md'))
  expect(document.activeElement).toBe(host.querySelector('[data-entry="A.md"]'))
  expect(button(host, 'New note')).toBeTruthy()
  unmount()
})

it('has no chats to switch to without an AI', () => {
  keepState('sidebar', 'chats')
  const { host, unmount } = render(navigation(vault))
  expect(host.querySelector('[role="tab"]')).toBeNull()
  expect(host.querySelector('[data-entry="A.md"]')).not.toBeNull()
  unmount()
})

it('starts a folder chat from the folder context menu when AI chats are enabled', async () => {
  const folder: Entry = { id: 'f-thesis', path: 'Thesis', kind: 'folder', revision: 1, size: 0, hash: '' }
  const chats = {
    active: '',
    news: [],
    create: vi.fn(),
    createInFolder: vi.fn(),
    open: vi.fn(),
    remove: vi.fn(),
  }
  const { host, unmount } = render(
    navigation({ ...vault, entries: [folder, note('Thesis/One.md')] }, { chats }),
  )
  const row = host.querySelector<HTMLElement>('[data-entry="f-thesis"]')!
  await act(async () => {
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  })
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  const newChat = items.find((item) => item.textContent.trim() === 'New chat')
  expect(newChat).toBeTruthy()
  await act(async () => newChat!.click())
  expect(chats.createInFolder).toHaveBeenCalledExactlyOnceWith('f-thesis')
  unmount()
})

/** The sidebar with a vault that carries out what it is told. */
function Working({ paths }: { paths: string[] }) {
  const [entries, setEntries] = useState(() => paths.map(note))
  const change = async (id: string, next: Partial<Entry>) =>
    setEntries((all) => all.map((entry) => (entry.id === id ? { ...entry, ...next } : entry)))
  return navigation({
    ...vault,
    entries,
    trash: (id: string) => change(id, { deleted: true }),
    move: (id: string, path: string) => change(id, { path }),
  })
}

it('goes on to the next row when one goes to the trash, or else to the one before', async () => {
  const { host } = render(<Working paths={['A.md', 'B.md', 'C.md', 'D.md']} />)
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-entry="${id}"]`)!
  const press = (id: string, key: string) =>
    act(async () => void row(id).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
  const pick = (id: string) =>
    act(async () => void row(id).dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })))
  act(() => row('B.md').focus())
  await press('B.md', 'Delete')
  expect(document.activeElement).toBe(row('C.md'))
  // The open note is the first one that is picked.
  for (const id of ['D.md', 'A.md', 'C.md']) await pick(id)
  await press('C.md', 'Delete')
  expect(document.activeElement).toBe(row('A.md'))
})

it('tells what went to the trash before one failed, and can take it back', async () => {
  const trash = vi.fn(async (id: string) => {
    if (id === 'C.md') throw new Error('The storage is full.')
  })
  const restore = vi.fn()
  const entries = ['A.md', 'B.md', 'C.md', 'D.md'].map(note)
  const { host } = render(navigation({ ...vault, entries, trash, restore }))
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-entry="${id}"]`)!
  await act(
    async () =>
      void row('D.md').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }),
      ),
  )
  await act(
    async () =>
      void row('D.md').dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })),
  )
  const [message, undo] = vi.mocked(notify).mock.lastCall!
  expect(message).toBe('Moved 2 of 4 items to trash. The storage is full.')
  undo!()
  await vi.waitFor(() => expect(restore.mock.calls).toEqual([['A.md'], ['B.md']]))
})

describe('pinning files and folders', () => {
  const folder = (path: string): Entry => ({ ...note(path), kind: 'folder' })
  const picture: Entry = { ...note('Trips/map.png'), kind: 'asset' }
  const entries = [folder('Trips'), note('Trips/Packing.md'), picture, note('A.md'), note('B.md')]
  const list = (host: HTMLElement) => host.querySelector<HTMLElement>('[aria-label="Pinned"]')
  const pinned = (host: HTMLElement) =>
    [...(list(host)?.querySelectorAll<HTMLElement>('[data-entry]') ?? [])].map((row) => row.dataset.entry)
  const pin = (host: HTMLElement, id: string) =>
    list(host)!.querySelector<HTMLElement>(`[data-entry="${id}"]`)!
  const inTree = (host: HTMLElement, id: string) =>
    host.querySelector<HTMLElement>(`.fn-tree [data-entry="${id}"]`)!
  const press = (key: string, altKey = false) =>
    act(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key, altKey, bubbles: true, cancelable: true }),
      )
    })
  const pinAll = (...ids: string[]) =>
    ids.forEach((id, index) => {
      keepState(`pinned:${id}`, index + 1)
    })

  it('has a list only while something is pinned, which opens what is chosen', async () => {
    const onOpen = vi.fn()
    const { host } = render(navigation({ ...vault, entries }, { onOpen }))
    expect(list(host)).toBeNull()
    await choose(inTree(host, 'B.md'), 'Pin')
    await choose(inTree(host, 'Trips'), 'Pin')
    expect(pinned(host)).toEqual(['B.md', 'Trips'])
    act(() => pin(host, 'B.md').click())
    expect(onOpen).toHaveBeenLastCalledWith('B.md')
    // A folder opens in the tree.
    expect(inTree(host, 'Trips').ariaExpanded).toBe('false')
    act(() => pin(host, 'Trips').click())
    expect(document.activeElement).toBe(inTree(host, 'Trips'))
    expect(inTree(host, 'Trips').ariaExpanded).toBe('true')
    expect(onOpen).toHaveBeenCalledOnce()
    await choose(inTree(host, 'Trips'), 'Unpin')
    act(() => button(host, 'Unpin B').click())
    expect(list(host)).toBeNull()
  })

  it('is sorted with the keyboard, and the row keeps the focus', () => {
    pinAll('A.md', 'B.md', picture.id)
    const { host } = render(navigation({ ...vault, entries }))
    act(() => pin(host, 'A.md').focus())
    press('ArrowDown', true)
    expect(pinned(host)).toEqual(['B.md', 'A.md', picture.id])
    expect(document.activeElement).toBe(pin(host, 'A.md'))
    press('ArrowDown', true)
    press('ArrowDown', true)
    expect(pinned(host)).toEqual(['B.md', picture.id, 'A.md'])
    press('ArrowUp')
    expect(document.activeElement).toBe(pin(host, picture.id))
    expect(pinned(host).map((id) => readState(`pinned:${id}`))).toEqual([1, 2, 3])
  })

  it('goes on to the next row when one is unpinned', async () => {
    pinAll('A.md', 'B.md')
    const { host } = render(navigation({ ...vault, entries }))
    act(() => pin(host, 'A.md').focus())
    await choose(pin(host, 'A.md'), 'Unpin')
    expect(pinned(host)).toEqual(['B.md'])
    await vi.waitFor(() => expect(document.activeElement).toBe(pin(host, 'B.md')))
  })

  it('moves and deletes with the keys of the tree', async () => {
    giveDialogs()
    pinAll('A.md', 'B.md')
    const trash = vi.fn<Vault['trash']>(async () => {})
    const { host } = render(navigation({ ...vault, entries, trash }))
    const row = pin(host, 'A.md')
    act(() => row.focus())
    act(() => {
      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'µ', code: 'KeyM', altKey: true, bubbles: true }))
    })
    expect(document.querySelector('dialog[open]')?.textContent).toContain('Move')
    await act(
      async () => void row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })),
    )
    expect(trash).toHaveBeenCalledExactlyOnceWith('A.md')
  })

  it('renames in its own row', async () => {
    pinAll('A.md')
    const { host } = render(navigation({ ...vault, entries }))
    act(() => pin(host, 'A.md').focus())
    press('F2')
    const input = list(host)!.querySelector('input')!
    type(input, 'Plan')
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(calls.move).toHaveBeenLastCalledWith('A.md', 'Plan.md')
    expect(document.activeElement).toBe(pin(host, 'A.md'))
  })

  it('stays pinned under another name, and comes back from the trash to its place', () => {
    pinAll('A.md', 'B.md')
    const { host, rerender } = render(navigation({ ...vault, entries }))
    const others = entries.filter(({ id }) => id !== 'A.md')
    rerender(navigation({ ...vault, entries: [...others, { ...note('A.md'), path: 'Trips/Plan.md' }] }))
    expect(pin(host, 'A.md').textContent).toBe('Plan')
    rerender(navigation({ ...vault, entries: [...others, { ...note('A.md'), deleted: true }] }))
    expect(pinned(host)).toEqual(['B.md'])
    rerender(navigation({ ...vault, entries }))
    expect(pinned(host)).toEqual(['A.md', 'B.md'])
  })

  it('follows another device', async () => {
    pinAll('A.md')
    const { host } = render(navigation({ ...vault, entries }))
    // It moves there, now that nobody asks for less motion.
    const animate = vi.fn(() => ({ cancel() {} }) as Animation)
    Element.prototype.animate = animate
    await act(() =>
      fromDevice(
        { name: 'pinned', entry: 'B.md', value: '0' },
        { name: 'pinned', entry: 'gone', value: '7' },
      ),
    )
    expect(pinned(host)).toEqual(['B.md', 'A.md'])
    expect(animate).toHaveBeenCalled()
  })

  it('stays in view when a note is opened that is in it', () => {
    pinAll('B.md')
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    const { rerender } = render(navigation({ ...vault, entries }))
    scroll.mockClear()
    rerender(navigation({ ...vault, entries }, { active: 'B.md' }))
    expect(scroll).not.toHaveBeenCalled()
    rerender(navigation({ ...vault, entries }, { active: 'Trips/Packing.md' }))
    expect(scroll).toHaveBeenCalled()
  })
})

describe('hiding files and folders', () => {
  const folder = (path: string): Entry => ({ ...note(path), kind: 'folder' })
  const picture: Entry = { ...note('Trips/assets/map.png'), kind: 'asset' }
  const entries = [
    folder('Old'),
    note('Old/Tax.md'),
    folder('Trips'),
    folder('Trips/assets'),
    picture,
    note('A.md'),
    note('B.md'),
  ]
  const rows = (host: HTMLElement) =>
    [...host.querySelectorAll<HTMLElement>('[data-entry]')].map(
      (row) => row.dataset.entry + (row.dataset.hidden ? ' (hidden)' : ''),
    )
  const row = (host: HTMLElement, id: string) => host.querySelector<HTMLElement>(`[data-entry="${id}"]`)!

  it('takes a note away, puts the focus on the next one, and can take that back', async () => {
    const { host } = render(navigation({ ...vault, entries }, { active: 'B.md' }))
    act(() => row(host, 'A.md').focus())
    await choose(row(host, 'A.md'), 'Hide')
    expect(rows(host)).toEqual(['Old', 'Trips', 'B.md'])
    await vi.waitFor(() => expect(document.activeElement).toBe(row(host, 'B.md')))
    const [message, undo] = vi.mocked(notify).mock.lastCall!
    expect(message).toBe('“A” is hidden')
    act(() => undo!())
    expect(rows(host)).toEqual(['Old', 'Trips', 'A.md', 'B.md'])
    expect(readState('hidden:A.md')).toBeUndefined()
  })

  it('shows only the active hidden note and its hidden ancestor folders semi-transparently until left', async () => {
    keepState('hidden:Old', true)
    const nested = [
      ...entries,
      folder('Old/2023'),
      note('Old/2023/Earlier.md'),
      note('Old/Receipts.md'),
      folder('Skills'),
      note('Skills/Review.md'),
      note('Skills/Minutes.md'),
    ]
    const ref = createRef<NavigationHandle>()
    const show = (active: string) => navigation({ ...vault, entries: nested }, { active, ref })
    const { host, rerender } = render(show('Old/Tax.md'))

    // Only the hidden folder path and open hidden note show (marked hidden and selected), not siblings.
    expect(rows(host)).toEqual(['Old (hidden)', 'Old/Tax.md (hidden)', 'Trips', 'A.md', 'B.md'])
    expect(row(host, 'Old/Tax.md').getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector<HTMLElement>('.fn-inside[data-folder="Old"]')?.dataset.activeBranch).toBe(
      'true',
    )
    // Revealing the active hidden note focuses it without turning Show hidden on for the whole vault.
    act(() => ref.current!.reveal('Old/Tax.md'))
    expect(document.activeElement).toBe(row(host, 'Old/Tax.md'))
    expect(readState('showHidden')).toBeUndefined()

    // Switching to a Folio-hidden skill swaps the temporary hidden branch.
    rerender(show('Skills/Review.md'))
    expect(rows(host)).toEqual(['Skills (hidden)', 'Skills/Review.md (hidden)', 'Trips', 'A.md', 'B.md'])
    expect(row(host, 'Skills/Review.md').getAttribute('aria-selected')).toBe('true')

    // Switching to a visible note removes the temporary hidden branch again.
    rerender(show('A.md'))
    expect(rows(host)).toEqual(['Trips', 'A.md', 'B.md'])

    // Hiding the currently active note keeps it pale in place until another note is opened.
    act(() => row(host, 'A.md').focus())
    await choose(row(host, 'A.md'), 'Hide')
    expect(rows(host)).toEqual(['Trips', 'A.md (hidden)', 'B.md'])
    expect(document.activeElement).toBe(row(host, 'A.md'))
    rerender(show('B.md'))
    expect(rows(host)).toEqual(['Trips', 'B.md'])
  })

  it('shows what is hidden on request, and unhides it with the folder around it', async () => {
    keepState('hidden:Old', true)
    keepState('showHidden', true)
    for (const id of ['Old', 'Trips', 'Trips/assets']) keepState(`folder:${id}`, true)
    const { host } = render(navigation({ ...vault, entries }))
    expect(rows(host)).toEqual([
      'Old (hidden)',
      'Old/Tax.md (hidden)',
      'Trips',
      'Trips/assets (hidden)',
      'Trips/assets/map.png (hidden)',
      'A.md',
      'B.md',
    ])
    await choose(row(host, 'Old/Tax.md'), 'Unhide “Old”')
    await choose(row(host, picture.id), 'Unhide “assets”')
    expect(rows(host).join()).not.toContain('hidden')
    expect([readState('hidden:Old'), readState('hidden:Trips/assets')]).toEqual([undefined, false])
    vi.mocked(notify).mockClear()
    await choose(row(host, 'B.md'), 'Hide')
    // It is still there to see.
    expect(rows(host).at(-1)).toBe('B.md (hidden)')
    expect(notify).not.toHaveBeenCalled()
  })

  it('follows another device', async () => {
    const { host } = render(navigation({ ...vault, entries }))
    await act(() => fromDevice({ name: 'hidden', entry: 'Trips', value: 'true' }))
    // It folds away first.
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)))
    expect(rows(host)).toEqual(['Old', 'A.md', 'B.md'])
  })

  it('shows hidden files when one of them is looked for, and nothing for an attachment', () => {
    keepState('hidden:Old', true)
    const ref = createRef<NavigationHandle>()
    const { host } = render(navigation({ ...vault, entries }, { ref }))
    act(() => ref.current!.reveal(picture.path))
    expect(readState('showHidden')).toBeUndefined()
    act(() => ref.current!.reveal('Old/Tax.md'))
    expect(document.activeElement).toBe(row(host, 'Old/Tax.md'))
    expect(readState('showHidden')).toBe(true)
  })
})

it('focuses notes opened from search, not from sidebar clicks', () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  HTMLElement.prototype.showPopover = () => {}
  Element.prototype.getAnimations = () => []
  const entries = [note('A.md'), note('B.md')]
  const onOpen = vi.fn()
  const ref = createRef<NavigationHandle>()
  const { host, unmount } = render(
    navigation({ ...vault, entries }, { active: 'A.md', latest: [entries[1]], onOpen, ref }),
  )
  act(() => host.querySelector<HTMLElement>('[data-entry="B.md"]')!.click())
  expect(onOpen).toHaveBeenLastCalledWith('B.md')
  act(() => ref.current!.search())
  const input = document.querySelector<HTMLInputElement>('.fn-query input')!
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(onOpen).toHaveBeenLastCalledWith('B.md', undefined, true)
  unmount()
})

it('opens search prioritized for the active sidebar tab', async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  HTMLElement.prototype.showPopover = () => {}
  Element.prototype.getAnimations = () => []
  const chat = { id: 'c-prev', title: 'Creamy risotto', at: '2020-05-01T00:00:00Z' }
  const fetchSpy = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => new Response(JSON.stringify({ chats: [chat] }), { status: 200 }))
  try {
    const chats = {
      active: '',
      news: [],
      create: vi.fn(),
      createInFolder: vi.fn(),
      open: vi.fn(),
      remove: vi.fn(),
    }
    const entries = [note('Risotto.md'), note('B.md')]
    const live = {
      ...vault,
      entries,
      watch: () => () => {},
      search: async () => ({ hits: [], partial: false }),
    } as unknown as Vault
    const ref = createRef<NavigationHandle>()
    const { host, unmount } = render(navigation(live, { active: 'B.md', latest: [entries[0]], chats, ref }))
    const tab = (name: string) =>
      [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) => el.textContent === name)!

    // On Files tab: notes placeholder and recent notes first.
    await act(async () => ref.current!.search())
    expect(document.querySelector<HTMLInputElement>('.fn-query input')!.placeholder).toBe(
      'Search notes and chats, or # for tags…',
    )
    expect([...document.querySelectorAll('[role=option] strong')].map((el) => el.textContent)).toEqual([
      'Risotto',
    ])
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click())

    // Switch to Chats tab: chats placeholder and recent chats first.
    await act(async () => tab('Chats').click())
    await act(async () => ref.current!.search())
    expect(document.querySelector<HTMLInputElement>('.fn-query input')!.placeholder).toBe(
      'Search chats and notes, or # for tags…',
    )
    await vi.waitFor(() =>
      expect([...document.querySelectorAll('[role=option] strong')].map((el) => el.textContent)).toEqual([
        'Creamy risotto',
      ]),
    )
    unmount()
  } finally {
    fetchSpy.mockRestore()
  }
})

it('marks levels, active branch guides, sibling spacers and row actions in nested folders', () => {
  const folder = (path: string): Entry => ({ ...note(path), kind: 'folder' })
  const entries = [
    folder('English'),
    folder('English/Words'),
    folder('English/Words/Anime'),
    note('English/Words/Anime/Project.md'),
    note('English/Words/Anime/Nia Liston.md'),
    note('English/Words/General.md'),
  ]
  for (const id of ['English', 'English/Words', 'English/Words/Anime']) keepState(`folder:${id}`, true)
  const { host, rerender, unmount } = render(
    navigation({ ...vault, entries }, { active: 'English/Words/Anime/Nia Liston.md' }),
  )
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-entry="${id}"]`)!
  const group = (id: string) => host.querySelector<HTMLElement>(`.fn-inside[data-folder="${id}"]`)!

  // Every row and open folder group gets its nesting level for elastic indent & continuous rails.
  expect(row('English').style.getPropertyValue('--level')).toBe('1')
  expect(group('English').style.getPropertyValue('--level')).toBe('1')
  expect(row('English/Words').style.getPropertyValue('--level')).toBe('2')
  expect(group('English/Words').style.getPropertyValue('--level')).toBe('2')
  expect(row('English/Words/Anime/Nia Liston.md').style.getPropertyValue('--level')).toBe('4')

  // Direct parent group of the open note is marked as the active branch.
  expect(group('English/Words/Anime').dataset.activeBranch).toBe('true')
  expect(group('English/Words').dataset.activeBranch).toBeUndefined()
  expect(group('English').dataset.activeBranch).toBeUndefined()

  // Notes reserve the chevron gutter; folders expose action counts (1 plain, 2 with project note).
  expect(row('English/Words/General.md').querySelector('.fn-chevron-spacer')).not.toBeNull()
  expect(row('English/Words/General.md').dataset.actions).toBeUndefined()
  expect(row('English/Words').dataset.actions).toBe('1')
  expect(row('English/Words/Anime').dataset.actions).toBe('2')

  // Switching active notes moves the active branch marker to the new parent folder.
  rerender(navigation({ ...vault, entries }, { active: 'English/Words/General.md' }))
  expect(group('English/Words').dataset.activeBranch).toBe('true')
  expect(group('English/Words/Anime').dataset.activeBranch).toBeUndefined()

  // Renaming a folder clears its action overlay so the input takes the full row.
  act(() => {
    row('English/Words').dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }))
  })
  expect(row('English/Words').dataset.actions).toBeUndefined()
  unmount()
})

describe('focusing a folder (temporary tree root)', () => {
  const folder = (path: string, id = path): Entry => ({ ...note(path), id, kind: 'folder' })
  const deepEntries = () => [
    folder('Work'),
    folder('Work/Platform'),
    folder('Work/Platform/Search'),
    folder('Work/Platform/Search/Ranking'),
    note('Work/Platform/Search/Ranking/Project.md'),
    note('Work/Platform/Search/Ranking/Hybrid.md'),
    folder('Work/Platform/Search/Ranking/Benchmarks'),
    note('Work/Platform/Search/Ranking/Benchmarks/Recall.md'),
    folder('Work/Empty'),
    folder('Personal'),
    note('Personal/Diary.md'),
  ]
  const treeIds = (host: HTMLElement) =>
    [...host.querySelectorAll<HTMLElement>('.fn-tree [data-entry]')].map((el) => el.dataset.entry)
  const treeRow = (host: HTMLElement, id: string) =>
    host.querySelector<HTMLElement>(`.fn-tree [data-entry="${id}"]`)

  it('focuses a folder from the context menu, resets levels, and navigates via the scope bar', async () => {
    const entries = deepEntries()
    for (const id of [
      'Work',
      'Work/Platform',
      'Work/Platform/Search',
      'Work/Platform/Search/Ranking',
      'Work/Platform/Search/Ranking/Benchmarks',
    ])
      keepState(`folder:${id}`, true)
    const onOpen = vi.fn()
    const { host, unmount } = render(
      navigation({ ...vault, entries }, { active: 'Work/Platform/Search/Ranking/Hybrid.md', onOpen }),
    )

    // No extra hover focus button is added on folder rows; drill-in lives in the context menu.
    expect(treeRow(host, 'Work/Platform/Search/Ranking')!.dataset.actions).toBe('2')
    await choose(treeRow(host, 'Work/Platform/Search/Ranking')!, 'Focus folder')

    // Only children of the focused folder are rendered, reset to level 1.
    expect(treeIds(host)).toEqual([
      'Work/Platform/Search/Ranking/Benchmarks',
      'Work/Platform/Search/Ranking/Benchmarks/Recall.md',
      'Work/Platform/Search/Ranking/Hybrid.md',
    ])
    expect(treeRow(host, 'Work/Platform/Search/Ranking/Benchmarks')!.style.getPropertyValue('--level')).toBe(
      '1',
    )
    expect(
      treeRow(host, 'Work/Platform/Search/Ranking/Benchmarks/Recall.md')!.style.getPropertyValue('--level'),
    ).toBe('2')

    // Scope header shows vault root, collapsed middle menu, immediate parent, title, project note, and exit.
    const scope = host.querySelector<HTMLElement>('.fn-scope-bar')!
    expect(scope).not.toBeNull()
    expect(scope.querySelector('.fn-scope-title-text')?.textContent).toBe('Ranking')
    expect(scope.textContent).toContain('Notes')
    expect(scope.textContent).toContain('Search')
    expect(button(scope, 'Show all files')).toBeDefined()

    // Project note button in the scope bar opens the focused folder's Project.md.
    act(() => button(scope, 'Project note of Ranking').click())
    expect(onOpen).toHaveBeenLastCalledWith('Work/Platform/Search/Ranking/Project.md')

    // Overflow ellipsis menu jumps directly to a skipped middle ancestor ("Platform").
    await act(async () => button(scope, 'Parent folders').click())
    const parentMenu = document.querySelector<HTMLElement>('[aria-label="Parent folders"][role="menu"]')!
    const items = [...parentMenu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(items.map((el) => el.textContent.trim())).toEqual(['Work', 'Platform'])
    await act(async () => items[1].click())
    expect(host.querySelector('.fn-scope-title-text')?.textContent).toBe('Platform')
    expect(treeIds(host)).toContain('Work/Platform/Search')

    // Up button steps to depth 1 ("Work"), where the redundant × exit button is omitted.
    act(() => button(host, 'Up to Work').click())
    expect(host.querySelector('.fn-scope-title-text')?.textContent).toBe('Work')
    expect(button(host.querySelector<HTMLElement>('.fn-scope-bar')!, 'Show all files')).toBeUndefined()

    // Back button exits to full vault root and restores keyboard focus to the exited folder.
    act(() => button(host, 'Back to Notes').click())
    expect(host.querySelector('.fn-scope-bar')).toBeNull()
    expect(treeIds(host)).toContain('Personal')
    expect(document.activeElement).toBe(treeRow(host, 'Work'))
    unmount()
  })

  it('creates new notes and folders inside the focused folder and scopes Collapse all', async () => {
    const entries = deepEntries()
    for (const id of ['Work', 'Work/Platform', 'Work/Platform/Search', 'Personal'])
      keepState(`folder:${id}`, true)
    const ref = createRef<NavigationHandle>()
    const { host, unmount } = render(navigation({ ...vault, entries }, { ref }))
    calls.create.mockClear()

    await choose(treeRow(host, 'Work/Platform')!, 'Focus folder')
    await act(async () => button(host, 'New note in Platform').click())
    expect(calls.create).toHaveBeenLastCalledWith('Work/Platform/Untitled.md', 'note', '')

    // Global New note shortcut (via ref.create) also targets the focused folder.
    await act(async () => ref.current!.create('note'))
    expect(calls.create).toHaveBeenLastCalledWith('Work/Platform/Untitled.md', 'note', '')

    // Collapse all collapses folders inside Platform while keeping Personal open outside.
    await act(async () => button(host, 'File options').click())
    const menuItems = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    const collapseAll = menuItems.find((el) => el.textContent.trim() === 'Collapse all')!
    await act(async () => collapseAll.click())
    expect(treeRow(host, 'Work/Platform/Search')!.ariaExpanded).toBe('false')
    // Exit focus via File options -> Show all files; Personal is still expanded.
    await act(async () => button(host, 'File options').click())
    const showAll = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (el) => el.textContent.trim() === 'Show all files',
    )!
    await act(async () => showAll.click())
    expect(treeRow(host, 'Personal')!.ariaExpanded).toBe('true')
    unmount()
  })

  it('supports keyboard drill-in/up, empty state, and drags out onto scope breadcrumbs', async () => {
    const entries = deepEntries()
    keepState('folder:Work', true)
    const { host, unmount } = render(navigation({ ...vault, entries }))
    calls.move.mockClear()

    // Alt+ArrowRight drills into Empty folder and shows scoped empty message.
    act(() => treeRow(host, 'Work/Empty')!.focus())
    act(() => {
      treeRow(host, 'Work/Empty')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }),
      )
    })
    expect(host.querySelector('.fn-scope-title-text')?.textContent).toBe('Empty')
    expect(host.querySelector('.fn-tree-empty')?.textContent).toBe('This folder is empty')
    expect(document.activeElement).toBe(host.querySelector('.fn-scope-back'))

    // Step up to Work, then drill into Platform and drag Search onto the Vault crumb.
    act(() => button(host, 'Up to Work').click())
    expect(host.querySelector('.fn-scope-title-text')?.textContent).toBe('Work')
    // Alt+ArrowLeft steps back out to vault root.
    act(() => treeRow(host, 'Work/Platform')!.focus())
    act(() => {
      treeRow(host, 'Work/Platform')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true }),
      )
    })
    expect(host.querySelector('.fn-scope-bar')).toBeNull()

    // Drill into Work/Platform via Alt+Click and drag Search onto the Work breadcrumb.
    act(() => {
      treeRow(host, 'Work/Platform')!.dispatchEvent(new MouseEvent('click', { altKey: true, bubbles: true }))
    })
    const searchRow = treeRow(host, 'Work/Platform/Search')!
    const workCrumb = host.querySelector<HTMLElement>('.fn-scope-trail [data-drop-folder="Work"]')!
    let under: Element = searchRow
    document.elementFromPoint = () => under
    const point = (target: EventTarget, type: string, clientX: number) =>
      act(async () => {
        target.dispatchEvent(
          new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, clientX, clientY: 5 }),
        )
      })
    await point(searchRow, 'pointerdown', 5)
    await point(document, 'pointermove', 40)
    expect(host.querySelector('.fn-drop')?.textContent).toBe('Move to Platform')
    under = workCrumb
    await point(document, 'pointermove', 60)
    expect(workCrumb.dataset.target).toBe('true')
    await point(document, 'pointerup', 60)
    expect(calls.move).toHaveBeenLastCalledWith('Work/Platform/Search', 'Work/Search')
    unmount()
    await new Promise((resolve) => setTimeout(resolve, 60))
  })

  it('follows renames by stable ID, steps up when deleted, and exits on explicit outside reveal', async () => {
    const work = folder('Work', 'id-work')
    const plat = folder('Work/Platform', 'id-plat')
    const doc = { ...note('Work/Platform/Spec.md'), id: 'id-spec' }
    const other = { ...note('Personal/Diary.md'), id: 'id-diary' }
    const personal = folder('Personal', 'id-personal')
    keepState('folder:id-work', true)
    const ref = createRef<NavigationHandle>()
    const initial = [work, plat, doc, personal, other]
    const { host, rerender, unmount } = render(
      navigation({ ...vault, entries: initial }, { active: 'id-spec', ref }),
    )

    await choose(treeRow(host, 'id-plat')!, 'Focus folder')
    expect(host.querySelector('.fn-scope-title-text')?.textContent).toBe('Platform')

    // Implicitly opening a note outside the focused folder keeps focus intact.
    rerender(navigation({ ...vault, entries: initial }, { active: 'id-diary', ref }))
    expect(host.querySelector('.fn-scope-title-text')?.textContent).toBe('Platform')

    // Renaming the focused folder keeps focus on it by ID and updates the header.
    const renamed = [
      work,
      { ...plat, path: 'Work/Core Infra' },
      { ...doc, path: 'Work/Core Infra/Spec.md' },
      personal,
      other,
    ]
    rerender(navigation({ ...vault, entries: renamed }, { active: 'id-diary', ref }))
    expect(host.querySelector('.fn-scope-title-text')?.textContent).toBe('Core Infra')

    // Explicitly revealing a file outside exits focus and focuses that file.
    act(() => ref.current!.reveal('Personal/Diary.md'))
    expect(host.querySelector('.fn-scope-bar')).toBeNull()
    expect(document.activeElement).toBe(treeRow(host, 'id-diary'))

    // Focusing again and deleting the focused folder steps gracefully up to its parent ("Work").
    await choose(treeRow(host, 'id-plat')!, 'Focus folder')
    const deleted = [
      work,
      { ...plat, path: 'Work/Core Infra', deleted: true },
      { ...doc, path: 'Work/Core Infra/Spec.md', deleted: true },
      personal,
      other,
    ]
    rerender(navigation({ ...vault, entries: deleted }, { active: 'id-diary', ref }))
    expect(host.querySelector('.fn-scope-title-text')?.textContent).toBe('Work')
    unmount()
  })
})
