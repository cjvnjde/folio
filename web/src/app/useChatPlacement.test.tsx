// @vitest-environment jsdom
import { act, useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Document, Entry } from '../api'
import type { AssistantHandle } from '../assistant/state/types'
import { useOwnChat } from '../chats/useOwnChat'
import type { Vault } from '../sync/types'
import { renderHook } from '../ui/testing'
import { parsePreferences } from './preferences'
import { useChatPlacement } from './useChatPlacement'
import { usePageNavigation } from './usePageNavigation'
import type { Screen } from './useScreen'

beforeEach(() => localStorage.clear())

const wide: Screen = { small: false, narrow: false, touch: false, dark: false }
const small: Screen = { ...wide, small: true, narrow: true }
const entry = (path: string, kind: Entry['kind'] = 'note'): Entry => ({
  id: path,
  path,
  kind,
  revision: 1,
  size: 1,
  hash: path,
})
const entries = [
  ...['A.md', 'B.md', 'C.md'].map((path) => entry(path)),
  entry('Trips', 'folder'),
  entry('Paper.pdf', 'asset'),
]
const address = {
  // Without a page in it, the first note opens.
  a: '/',
  chatOfA: '/chat/of-a?note=A.md',
  chat: '/chat/alone',
}

/** A workspace with its pages and chats, and how it stands now. */
async function workspace(at: string, screen = wide) {
  history.replaceState(null, '', at)
  const assistant = { showConversation: vi.fn(), write: vi.fn(), compose: vi.fn(), collapse: vi.fn() }
  const { result } = renderHook(() => {
    const [prefs, setPrefs] = useState(() => parsePreferences({}, true))
    const [doc, setDoc] = useState<Document | null>(null)
    const open = async (id: string | null) => {
      const note = entries.find((entry) => entry.id === id && entry.kind === 'note')
      setDoc(note ? { ...note, text: '', threads: [] } : null)
    }
    const pages = usePageNavigation({
      vault: { entries, doc, open, loading: false, online: true } as unknown as Vault,
      editor: { current: null },
      jumpTo() {},
      refocus() {},
      onOpened: (leftChat) => placement.onOpened(leftChat),
      onChoose() {},
    })
    const chats = useOwnChat({
      enabled: true,
      newKey: 'new',
      page: pages.chat,
      openPage: (next, instead) => pages.openChat(next, { instead }),
      focus() {},
    })
    const placement = useChatPlacement({
      pages,
      chats,
      entries,
      prefs,
      update: (change) => setPrefs((before) => ({ ...before, ...change })),
      screen,
      assistant: { current: assistant as unknown as AssistantHandle },
      refocus() {},
    })
    return { ...placement, prefs, pages }
  }, undefined)
  type Placement = typeof result.current
  /** Does something and waits for what follows from it. */
  const does = (what: (placement: Placement) => unknown) =>
    act(async () => {
      await what(result.current)
      await new Promise((resolve) => setTimeout(resolve))
    })
  await does(() => {})
  return {
    assistant,
    does,
    now: () => result.current,
    /** The open page, the chat that has all of it or stays beside it, and the panel at the right. */
    stands: () => {
      const { pages, own, beside, panels } = result.current
      return { page: pages.doc?.id ?? pages.item?.id, own: own?.id, beside: beside?.id, side: panels.side }
    },
  }
}

it('has the chat of a note over it, until the owner moves the one of this note to the right', async () => {
  const { does, now, stands } = await workspace(address.a)
  expect(now()).toMatchObject({ chatBeside: false, isBelow: true })
  await does(({ move }) => move!(true))
  expect(now()).toMatchObject({ chatBeside: true, isBelow: false })
  expect(stands()).toEqual({ page: 'A.md', side: 'Chat' })

  await does(({ pages }) => pages.open('B.md'))
  expect(now()).toMatchObject({ chatBeside: false, isBelow: true })
  expect(stands().side).toBeNull()
  await does(({ pages }) => pages.open('A.md'))
  expect(stands().side).toBe('Chat')

  await does(({ move }) => move!(false))
  expect(now()).toMatchObject({ chatBeside: false, isBelow: true })
  expect(stands().side).toBeNull()
})

it('has no field below a file, which only has the place beside it', async () => {
  const { does, now } = await workspace(address.a)
  await does(({ pages }) => pages.open('Paper.pdf'))
  expect(now()).toMatchObject({ isBelow: false })
  await does(({ pages }) => pages.open('A.md'))
  expect(now()).toMatchObject({ isBelow: true })
})

it('keeps a chat at the right once a page was opened from it, with a row of these pages', async () => {
  const { assistant, does, now, stands } = await workspace(address.chat)
  expect(stands()).toEqual({ own: 'alone', side: null })
  await does(({ openBeside }) => openBeside('A.md'))
  expect(stands()).toEqual({ page: 'A.md', beside: 'alone', side: 'Chat' })
  expect(assistant.write).toHaveBeenLastCalledWith('A.md')
  await does(({ follow }) => follow('B.md'))
  await does(({ pages }) => pages.open('Paper.pdf'))
  expect(stands()).toEqual({ page: 'Paper.pdf', beside: 'alone', side: 'Chat' })
  const row = () => now().notes?.map(({ id }) => id)
  expect(row()).toEqual(['A.md', 'B.md', 'Paper.pdf'])

  // The open one makes way for the next, or else for the one before it. Another just leaves.
  await does(({ leaveNote }) => leaveNote('A.md'))
  expect(stands().page).toBe('Paper.pdf')
  await does(({ leaveNote }) => leaveNote('Paper.pdf'))
  expect(stands()).toEqual({ page: 'B.md', beside: 'alone', side: 'Chat' })
  expect(row()).toEqual(['B.md'])
})

it('opens a linked page directly from a chat over its note, without moving the chat to the right', async () => {
  const { assistant, does, now, stands } = await workspace(address.a)
  await does(({ onNoteChat }) => onNoteChat('of-a'))
  expect(now()).toMatchObject({ chatBeside: false, isBelow: true })
  await does(({ follow }) => follow('B.md'))
  expect(stands()).toEqual({ page: 'B.md', side: null })
  expect(now().notes).toBeUndefined()
  expect(assistant.write).not.toHaveBeenCalled()

  // Direct openBeside (such as from an assistant UI action) behaves the same from bottom mode.
  await does(({ pages }) => pages.open('A.md'))
  await does(({ onNoteChat }) => onNoteChat('of-a'))
  await does(({ openBeside }) => openBeside('C.md'))
  expect(stands()).toEqual({ page: 'C.md', side: null })
  expect(now().notes).toBeUndefined()
  expect(assistant.write).not.toHaveBeenCalled()
})

it('brings the chat of a note along only when it is in the right panel and a page is opened from it', async () => {
  const { assistant, does, now, stands } = await workspace(address.a)
  await does(({ move }) => move!(true))
  await does(({ onNoteChat }) => onNoteChat('of-a'))
  await does(({ pages }) => pages.open('B.md'))
  expect(stands()).toEqual({ page: 'B.md', side: null })
  await does(({ pages }) => pages.open('A.md'))
  await does(({ onNoteChat }) => onNoteChat('of-a'))
  await does(({ follow }) => follow('B.md'))
  expect(stands()).toEqual({ page: 'B.md', beside: 'of-a', side: 'Chat' })
  expect(now().notes?.map(({ id }) => id)).toEqual(['A.md', 'B.md'])
  expect(assistant.write).toHaveBeenLastCalledWith('B.md')
})

it('gives a note its own chat when the owner goes there without the one that was open', async () => {
  const { assistant, does, stands } = await workspace(address.chat)
  await does(({ openBeside }) => openBeside('A.md'))
  // From the whole page, which the same chat has again.
  await does(({ maximize }) => maximize!({ id: 'alone' }))
  await does(({ pages }) => pages.open('B.md'))
  expect(stands()).toEqual({ page: 'B.md', side: null })
  // To a chat of a note, while another one is beside the page.
  await does(({ maximize }) => maximize!({ id: 'alone' }))
  await does(({ openBeside }) => openBeside('B.md'))
  await does(({ show }) => show({ id: 'of-a', documentId: 'A.md' }))
  expect(stands()).toEqual({ page: 'A.md', side: null })
  expect(assistant.showConversation).toHaveBeenLastCalledWith('A.md', 'of-a', expect.any(Promise))
})

it('opens a chat of a folder or of nothing on the whole page', async () => {
  const { does, stands } = await workspace(address.a)
  await does(({ show }) => show({ id: 'of-trips', documentId: 'Trips' }))
  expect(stands()).toEqual({ own: 'of-trips', side: null })
  expect(location.search).toBe('?folder=Trips')
  await does(({ show }) => show({ id: 'alone' }))
  expect(stands().own).toBe('alone')
})

it('leads from the whole page back to the note of the chat, which then has its place there', async () => {
  const { assistant, does, now, stands } = await workspace(address.chatOfA)
  expect(now().subject?.id).toBe('A.md')
  await does(({ own }) => own!.goBeside!())
  expect(stands()).toEqual({ page: 'A.md', side: 'Chat' })
  expect(now().chatBeside).toBe(true)
  expect(assistant.showConversation).toHaveBeenLastCalledWith('A.md', 'of-a', expect.any(Promise))

  await does(({ maximize }) => maximize!({ id: 'of-a', documentId: 'A.md' }))
  await does(({ own }) => own!.goOver!())
  expect(stands()).toEqual({ page: 'A.md', side: null })
  expect(now()).toMatchObject({ chatBeside: false, isBelow: true })
})

it('leads back to what was open beside the chat last, if there was something', async () => {
  const { does, now, stands } = await workspace(address.chatOfA)
  await does(({ openBeside }) => openBeside('B.md'))
  await does(({ maximize }) => maximize!({ id: 'of-a', documentId: 'A.md' }))
  await does(({ own }) => own!.goBeside!())
  expect(stands()).toEqual({ page: 'B.md', beside: 'of-a', side: 'Chat' })

  // Only the chat of a note can be over one.
  await does(({ maximize }) => maximize!({ id: 'of-trips', documentId: 'Trips', folder: true }))
  expect(now().own).toMatchObject({ goBeside: undefined, goOver: undefined })
})

it('moves only the chat of the open note', async () => {
  const { does, now, stands } = await workspace(address.chatOfA)
  await does(({ openBeside }) => openBeside('B.md'))
  expect(now().move).toBeUndefined()
  await does(({ pages }) => pages.open('A.md'))
  await does(({ move }) => move!(false))
  expect(stands()).toEqual({ page: 'A.md', side: null })
  expect(now().chatBeside).toBe(false)
})

it('puts the chat where the assistant was asked to, and unfolds it', async () => {
  const { assistant, does, now, stands } = await workspace(address.a)
  await does(({ onNoteChat }) => onNoteChat('of-a'))
  await does(({ place }) => place('beside'))
  expect(stands()).toEqual({ page: 'A.md', side: 'Chat' })
  await does(({ place }) => place('minimized'))
  expect(stands().side).toBeNull()
  expect(now()).toMatchObject({ isBelow: false, prefs: { chatMinimized: true } })
  expect(assistant.collapse).toHaveBeenCalledOnce()
  await does(({ place }) => place('over'))
  expect(now()).toMatchObject({ isBelow: true, prefs: { chatMinimized: false } })
  await does(({ place }) => place('fullscreen'))
  expect(stands()).toEqual({ own: 'of-a', side: null })
  await does(({ place }) => place('over'))
  expect(stands()).toEqual({ page: 'A.md', side: null })
  await does(({ place }) => place('fullscreen', { id: 'alone' }))
  // There is no note to go to.
  await does(({ place }) => place('beside'))
  expect(stands().own).toBe('alone')
})

it('keeps the chat at the right until its panel is gone, which would show the one of the note', async () => {
  const { does, stands } = await workspace(address.chat)
  await does(({ openBeside }) => openBeside('A.md'))
  // The panel slides away.
  let isGone = () => {}
  const panel = document.body.appendChild(document.createElement('aside'))
  const slide = { finished: new Promise<void>((resolve) => (isGone = resolve)) }
  panel.getAnimations = () => [slide as unknown as Animation]
  document.body.getAnimations = () => []
  await does(({ shown }) => shown.chat.ref(panel))
  await does(({ closeTop }) => expect(closeTop()).toBe(true))
  expect(stands()).toEqual({ page: 'A.md', beside: 'alone', side: null })
  await does(isGone)
  await does(({ shown }) => shown.chat.ref(null))
  expect(stands()).toEqual({ page: 'A.md', side: null })
  await does(({ closeTop }) => expect(closeTop()).toBe(false))
  panel.remove()
})

it('has no place for a deleted chat, and leaves any other where it is', async () => {
  const { does, stands } = await workspace(address.chat)
  await does(({ openBeside }) => openBeside('A.md'))
  await does(({ onRemoved }) => onRemoved('of-a'))
  expect(stands()).toEqual({ page: 'A.md', beside: 'alone', side: 'Chat' })
  await does(({ onRemoved }) => onRemoved('alone'))
  expect(stands()).toEqual({ page: 'A.md', side: null })
})

it('says when another panel has the place of the chat', async () => {
  const { does, now } = await workspace(address.a)
  for (const [kind, isCovered] of [
    ['Comments', true],
    ['Chat', false],
    ['History', true],
    [null, false],
  ] as const) {
    await does(({ panels }) => panels.showSide(kind))
    expect(now().isCovered).toBe(isCovered)
  }
})

it('has only the sheet on a small screen', async () => {
  const { does, now, stands } = await workspace(address.a, small)
  expect(now()).toMatchObject({ chatBeside: true, move: undefined, maximize: undefined })
  await does(({ panels }) => panels.showTree(true))
  expect(now().isCovered).toBe(true)
  await does(({ showPanel }) => showPanel())
  expect(now().isCovered).toBe(false)
  expect(stands().side).toBe('Chat')

  // A note chat in the sheet also stays with a note opened from it.
  await does(({ pages }) => pages.open('A.md'))
  await does(({ onNoteChat }) => onNoteChat('of-a'))
  await does(({ follow }) => follow('B.md'))
  expect(stands()).toEqual({ page: 'B.md', beside: 'of-a', side: null })
  expect(now().notes?.map(({ id }) => id)).toEqual(['A.md', 'B.md'])

  await does(({ show }) => show({ id: 'of-trips', documentId: 'Trips' }))
  expect(now().own).toMatchObject({ id: 'of-trips', goBeside: undefined, goOver: undefined })
  // A note opens over the chat, which waits in the sheet. A file is alone.
  await does(({ openBeside }) => openBeside('B.md'))
  expect(stands()).toEqual({ page: 'B.md', beside: 'of-trips', side: null })
  await does(({ show }) => show({ id: 'alone' }))
  await does(({ openBeside }) => openBeside('Paper.pdf'))
  expect(stands()).toEqual({ page: 'Paper.pdf', side: null })
})
