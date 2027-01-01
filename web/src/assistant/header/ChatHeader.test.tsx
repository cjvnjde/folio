// @vitest-environment jsdom
import { act, createRef, useSyncExternalStore, type ComponentProps } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renameChat } from '../../api'
import { type } from '../../ui/testing'
import { render } from '../../ui/testingDom'
import { ChatHeader } from './ChatHeader'
import { clearState, readState } from '../../sync/appState'
import { freshChatKey } from '../state/freshChat'
import { keyOf } from '../state/ownChat'
import { workspace } from '../testing'
import type { AssistantProps } from '../state/types'

vi.mock('../../api', async (original) => ({
  ...(await original<typeof import('../../api')>()),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
  getCommentActivity: vi.fn(async () => ({})),
  renameChat: vi.fn(async () => {}),
}))
beforeEach(() => {
  clearState()
  vi.mocked(renameChat).mockClear()
})

/** Opens the menu of a note with the chats `a`, which is open, and `b`. */
async function open() {
  const { doc, options, book } = workspace()
  const chat = (id: string, text: string) => ({
    id,
    messages: [{ id: id + 'q', author: 'user' as const, text, at: '2026-12-26' }],
  })
  book.set(doc.id, { conversationId: 'a', conversations: [chat('a', 'Why?'), chat('b', 'How?')] })
  vi.spyOn(book, 'refresh').mockResolvedValue()
  const expand = vi.fn()
  function Header() {
    const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
    return (
      <ChatHeader
        {...{ book, page, doc, options, expand }}
        input={createRef()}
        docked
        onMenu={vi.fn()}
        minimize={vi.fn()}
        close={vi.fn()}
      />
    )
  }
  const { host, button } = await render(<Header />)
  await act(async () => button('Chats of this note').click())
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-chat="${id}"]`)
  return {
    host,
    book,
    options,
    expand,
    current: () => book.get(doc.id).conversationId,
    row,
    tool: (id: string, name: string) => row(id)!.querySelector<HTMLElement>(`[aria-label="${name}"]`),
    field: () => document.querySelector<HTMLInputElement>('.chat-name')!,
    menu: () => document.querySelector('.ai-menu[data-open]'),
  }
}
const press = (target: HTMLElement, key: string) =>
  act(async () => void target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))

it('renames a chat of the note in its row, without opening it', async () => {
  const { host, row, tool, field, menu, current, expand } = await open()
  // The mouse or the keyboard was at another chat before.
  await act(async () => row('a')!.focus())
  await act(async () => tool('b', 'Rename')!.click())
  expect(document.activeElement).toBe(field())
  type(field(), 'Steps')
  await press(field(), 'Enter')
  expect(renameChat).toHaveBeenCalledWith('b', 'Steps')
  expect(row('b')!.textContent).toBe('Steps')
  expect(document.activeElement).toBe(row('b'))
  expect(menu()).toBeTruthy()
  // The name of the open one shows in the header too.
  await press(row('a')!, 'F2')
  type(field(), 'Reasons')
  await press(field(), 'Enter')
  expect(host.textContent).toContain('Reasons')
  expect(current()).toBe('a')
  expect(expand).not.toHaveBeenCalled()
})

it('keeps the name after Escape, and the menu open', async () => {
  const { row, tool, field, menu } = await open()
  await act(async () => tool('b', 'Rename')!.click())
  type(field(), 'Steps')
  await press(field(), 'Escape')
  expect(renameChat).not.toHaveBeenCalled()
  expect(row('b')!.textContent).toBe('How?')
  expect(menu()).toBeTruthy()
})

it.each(['icon', 'key'])(
  'asks to delete a chat of the note with its %s, and closes the menu',
  async (way) => {
    const { row, tool, menu, options, current } = await open()
    if (way === 'key') await press(row('b')!, 'Backspace')
    else await act(async () => tool('b', 'Delete')!.click())
    const chat = { id: 'b', title: 'How?', at: '2026-12-26', documentId: 'page' }
    expect(options.removeChat).toHaveBeenCalledExactlyOnceWith(chat)
    expect(menu()).toBe(null)
    expect(current()).toBe('a')
  },
)

it('can’t rename a chat that the server doesn’t know yet', async () => {
  const { book, row, tool, field } = await open()
  const user = { id: 'cq', author: 'user' as const, text: 'When?', at: '2026-12-27' }
  const pending = { user, conversationId: 'c', ai: true, controller: new AbortController() }
  await act(async () => book.set('page', { running: [pending] }))
  expect(tool('c', 'Rename')).toBe(null)
  expect(tool('c', 'Delete')).toBeTruthy()
  await press(row('c')!, 'F2')
  expect(field()).toBe(null)
})

it('shows the icons of a chat that is held with a finger, and opens it with a tap', async () => {
  vi.useFakeTimers()
  try {
    const { row, current, expand } = await open()
    const touch = { bubbles: true, isPrimary: true, pointerType: 'touch' }
    const hold = (time: number) =>
      act(async () => {
        row('b')!.dispatchEvent(new PointerEvent('pointerdown', touch))
        vi.advanceTimersByTime(time)
        row('b')!.dispatchEvent(new PointerEvent('pointerup', touch))
        row('b')!.click()
      })
    await hold(600)
    expect(row('b')!.className).toBe('is-held')
    // No other one is highlighted beside it.
    expect(document.activeElement).toBe(row('b'))
    expect(current()).toBe('a')
    await hold(50)
    expect(current()).toBe('b')
    expect(expand).toHaveBeenCalledWith(true)
  } finally {
    vi.useRealTimers()
  }
})

it('toggles fresh-chat mode for the note from its chat menu', async () => {
  await open()
  const toggle = () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find((el) =>
      el.textContent?.includes('New chat on open'),
    )
  expect(toggle()?.getAttribute('aria-checked')).toBe('false')
  expect(readState(freshChatKey('page'))).toBeUndefined()
  await act(async () => toggle()!.click())
  expect(readState(freshChatKey('page'))).toBe(true)
})

describe('the places of a chat', () => {
  const go = { expand: vi.fn(), maximize: vi.fn(), move: vi.fn(), minimize: vi.fn(), close: vi.fn() }
  const apart = { id: 'c', fresh: false, create: vi.fn(), change: vi.fn(), onTitle: vi.fn() }
  const all = [
    'Give the chat the whole page',
    'Open chat over the note',
    'Open chat in right panel',
    'Open chat',
    'Open chat in right panel',
    'Minimize chat',
    'Close chat',
  ]
  /** The buttons for the places, of the chat of the open note or of another one. */
  async function places(
    props: Partial<ComponentProps<typeof ChatHeader>>,
    chat: Partial<AssistantProps> = {},
  ) {
    const { doc, options, book } = workspace()
    const key = chat.own || chat.beside ? keyOf('c') : doc.id
    const { host } = await render(
      <ChatHeader
        {...{ book, page: book.get(key), docked: false, onMenu: vi.fn(), ...go, ...props }}
        doc={{ ...doc, id: key }}
        options={{ ...options, ...chat }}
        input={createRef()}
      />,
    )
    const buttons = [
      host,
      ...(chat.own?.crumb ? [chat.own.crumb] : []),
      ...(chat.own?.tools ? [chat.own.tools] : []),
    ].flatMap((place) => [...place.querySelectorAll<HTMLElement>('button[aria-label]')])
    return buttons.filter(({ ariaLabel }) => all.includes(ariaLabel!))
  }
  const names = (buttons: HTMLElement[]) => buttons.map(({ ariaLabel }) => ariaLabel)

  it('groups bottom, sidebar, and fullscreen into a 3-way switcher with one minimize button', async () => {
    const bottom = await places({})
    expect(names(bottom)).toEqual([
      'Open chat over the note',
      'Open chat in right panel',
      'Give the chat the whole page',
      'Minimize chat',
    ])
    expect(bottom[0].getAttribute('aria-pressed')).toBe('true')
    expect(bottom[1].getAttribute('aria-pressed')).toBe('false')

    const docked = await places({ docked: true })
    expect(names(docked)).toEqual([
      'Open chat over the note',
      'Open chat in right panel',
      'Give the chat the whole page',
      'Minimize chat',
    ])
    expect(docked[0].getAttribute('aria-pressed')).toBe('false')
    expect(docked[1].getAttribute('aria-pressed')).toBe('true')
    for (const button of docked) await act(async () => button.click())
    expect(go.move).toHaveBeenCalledWith(false)
    expect(go.maximize).toHaveBeenCalledOnce()
    expect(go.minimize).toHaveBeenCalledOnce()
  })

  it('uses the same New chat title before the first message whether over or beside the note', async () => {
    const { doc, options, book } = workspace()
    const bottom = await render(
      <ChatHeader
        {...{ book, page: book.get(doc.id), doc, options, docked: false, onMenu: vi.fn(), ...go }}
        input={createRef()}
      />,
    )
    const sidebar = await render(
      <ChatHeader
        {...{ book, page: book.get(doc.id), doc, options, docked: true, onMenu: vi.fn(), ...go }}
        input={createRef()}
      />,
    )
    expect(bottom.button('Chats of this note').textContent).toBe('New chat')
    expect(sidebar.button('Chats of this note').textContent).toBe('New chat')
  })

  it('are not over a note for a chat that is not its own, and show Close chat instead of Minimize', async () => {
    const beside = { ...apart, close: vi.fn() }
    const docked = await places({ docked: true, move: undefined }, { beside })
    expect(names(docked)).toEqual(['Open chat in right panel', 'Give the chat the whole page', 'Close chat'])
    expect(docked[0].getAttribute('aria-pressed')).toBe('true')
  })

  it('leaves the whole page via the 3-way switcher for a note chat, or 2-way when only beside exists', async () => {
    const hosts = () => ({
      crumb: document.body.appendChild(document.createElement('div')),
      tools: document.body.appendChild(document.createElement('div')),
    })
    const own = () => ({ ...apart, host: null, ...hosts() })
    expect(names(await places({ docked: true }, { own: own() }))).toEqual([])

    const goBeside = vi.fn()
    const twoWay = await places({ docked: true }, { own: { ...own(), goBeside } })
    expect(names(twoWay)).toEqual(['Open chat in right panel', 'Give the chat the whole page'])
    expect(twoWay[1].getAttribute('aria-pressed')).toBe('true')
    await act(async () => twoWay[0].click())
    expect(goBeside).toHaveBeenCalledOnce()

    const goOver = vi.fn()
    const threeWay = await places({ docked: true }, { own: { ...own(), goOver, goBeside } })
    expect(names(threeWay)).toEqual([
      'Open chat over the note',
      'Open chat in right panel',
      'Give the chat the whole page',
    ])
    expect(threeWay[2].getAttribute('aria-pressed')).toBe('true')
    await act(async () => threeWay[0].click())
    expect(goOver).toHaveBeenCalledOnce()
  })
})

it('shows a folder breadcrumb menu with active projects and folder chats switcher', async () => {
  const { options, vault, book } = workspace()
  const folder = {
    id: 'f-thesis',
    path: 'Studies/Thesis',
    kind: 'folder' as const,
    revision: 1,
    size: 0,
    hash: '',
  }
  const rootProject = {
    id: 'p-root',
    path: 'Project.md',
    kind: 'note' as const,
    revision: 1,
    size: 1,
    hash: '',
  }
  const thesisProject = {
    id: 'p-thesis',
    path: 'Studies/Thesis/🎓 Project.md',
    kind: 'note' as const,
    revision: 1,
    size: 1,
    hash: '',
  }
  vault.entries = [folder, rootProject, thesisProject]
  book.set(folder.id, {
    conversationId: 'fc1',
    conversations: [
      { id: 'fc1', title: 'Literature gaps', messages: [{ id: '1', author: 'user', text: 'Gaps?', at: '' }] },
    ],
  })
  const revealFolder = vi.fn()
  const openBeside = vi.fn()
  const create = vi.fn()
  const own = {
    id: 'fc1',
    documentId: folder.id,
    folder: true,
    fresh: false,
    host: null,
    crumb: document.body.appendChild(document.createElement('div')),
    tools: document.body.appendChild(document.createElement('div')),
    create,
    change: vi.fn(),
    onTitle: vi.fn(),
  }
  await render(
    <ChatHeader
      book={book}
      page={book.get(folder.id)}
      doc={{ id: folder.id, path: folder.path, kind: 'folder' }}
      options={{ ...options, own, openBeside, revealFolder }}
      input={createRef()}
      docked
      expand={vi.fn()}
      onMenu={vi.fn()}
      minimize={vi.fn()}
      close={vi.fn()}
    />,
  )
  // Folder crumb opens the active Project.md chain + Reveal in tree.
  await act(async () => own.crumb.querySelector<HTMLElement>('[aria-label="Folder Thesis"]')!.click())
  const folderItems = [...document.querySelectorAll<HTMLElement>('.ai-menu[data-open] [role="menuitem"]')]
  expect(folderItems.map((el) => el.textContent.trim())).toEqual([
    'Project.md',
    'Studies/Thesis/🎓 Project.md',
    'Reveal in tree',
  ])
  await act(async () => folderItems[1].click())
  expect(openBeside).toHaveBeenCalledWith('p-thesis')

  // Chat title switcher opens folder chats and creates new chats inside the same folder.
  await act(async () => own.crumb.querySelector<HTMLElement>('[aria-label="Chats in Thesis"]')!.click())
  const chatItems = [...document.querySelectorAll<HTMLElement>('.ai-menu[data-open] [role="menuitem"]')]
  await act(async () => chatItems[0].click())
  expect(create).toHaveBeenCalledOnce()
})
