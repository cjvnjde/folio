// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { renderHook } from '../ui/testing'
import { useOwnChat, type ChatPlace } from './useOwnChat'

const focus = vi.fn()
const openPage = vi.fn(async (_: ChatPlace, _instead?: boolean) => true)
beforeEach(() => {
  localStorage.clear()
  focus.mockClear()
  openPage.mockClear()
})

function ownChat() {
  const props = {
    enabled: true,
    newKey: 'new',
    page: undefined as ChatPlace | undefined,
    openPage,
    focus,
  }
  const hook = renderHook(useOwnChat, props)
  return { ...hook, show: (change: Partial<typeof props>) => hook.rerender({ ...props, ...change }) }
}

it('goes back to a new chat until something was said in it', async () => {
  const { result, show } = ownChat()
  await act(() => result.current.create())
  const first = openPage.mock.lastCall![0].id
  await act(() => result.current.create())
  expect(openPage.mock.lastCall![0].id).toBe(first)
  expect(focus).not.toHaveBeenCalled()

  show({ page: { id: first } })
  expect(result.current.title).toBe('New chat')
  await act(() => result.current.create())
  expect(focus).toHaveBeenCalledOnce()

  act(() => result.current.own!.onTitle(first, 'Films'))
  expect(result.current.title).toBe('Films')
  await act(() => result.current.create())
  expect(openPage.mock.lastCall![0].id).not.toBe(first)
})

it('has no name for a chat from another device until that is known', () => {
  const { result, show } = ownChat()
  show({ page: { id: 'c' } })
  expect(result.current.title).toBe('')
  act(() => result.current.own!.onTitle('c', ''))
  expect(result.current.title).toBe('New chat')
  act(() => result.current.own!.onTitle('c', 'Films'))
  expect(result.current.title).toBe('Films')
})

it('is only there on its page, and while the assistant is on', () => {
  const { result, show } = ownChat()
  expect(result.current.own).toBeUndefined()
  show({ page: { id: 'c' } })
  expect(result.current.own).toMatchObject({ id: 'c' })
  show({ page: { id: 'c' }, enabled: false })
  expect(result.current.own).toBeUndefined()
})

it('gives another chat of the same note the page, without a step in the history', () => {
  const { result, show } = ownChat()
  show({ page: { id: 'c', documentId: 'note' } })
  act(() => result.current.own!.change('d'))
  expect(openPage).toHaveBeenLastCalledWith({ id: 'd', documentId: 'note' }, true)
})

it('keeps a chat beside the notes until it is closed, but not over a chat with the page', () => {
  const { result, show } = ownChat()
  expect(result.current.beside).toBeUndefined()
  act(() => result.current.keepBeside({ id: 'c', documentId: 'note' }))
  expect(result.current.beside).toMatchObject({ id: 'c', documentId: 'note' })
  act(() => result.current.beside!.change('d'))
  expect(result.current.beside).toMatchObject({ id: 'd', documentId: 'note' })
  // It is still there after going back from the page of a chat.
  show({ page: { id: 'd', documentId: 'note' } })
  expect(result.current.beside).toBeUndefined()
  show({})
  expect(result.current.beside).toMatchObject({ id: 'd' })
  // The panel still shows it while it slides away.
  act(() => result.current.beside!.close())
  expect(result.current).toMatchObject({ beside: { id: 'd' }, closing: true })
  act(() => result.current.keepBeside(undefined))
  expect(result.current).toMatchObject({ beside: undefined, closing: false })
})

it('stays at the right with a new chat that has no note', () => {
  const { result } = ownChat()
  act(() => result.current.keepBeside({ id: 'c' }))
  act(() => result.current.beside!.create())
  expect(result.current.beside).toMatchObject({ fresh: true })
  expect(result.current.beside!.documentId).toBeUndefined()
  expect(result.current.beside!.id).not.toBe('c')
  expect(openPage).not.toHaveBeenCalled()
})

it('writes the draft chat ID to localStorage only in trusted browsers', async () => {
  const untrusted = ownChat()
  await act(() => untrusted.result.current.create())
  expect(localStorage.getItem('new')).toBeNull()

  const trusted = renderHook(useOwnChat, {
    enabled: true,
    newKey: 'new',
    trusted: true,
    page: undefined as ChatPlace | undefined,
    openPage,
    focus,
  })
  await act(() => trusted.result.current.create())
  expect(localStorage.getItem('new')).toBeTruthy()
})

it('creates and stays in folder chats, reusing a fresh one until its first message', async () => {
  const { result, show } = ownChat()
  await act(() => result.current.createInFolder('f-thesis'))
  const first = openPage.mock.lastCall![0]
  expect(first).toMatchObject({ documentId: 'f-thesis', folder: true })
  await act(() => result.current.createInFolder('f-thesis'))
  expect(openPage.mock.lastCall![0].id).toBe(first.id)

  show({ page: first })
  expect(result.current.own).toMatchObject({ documentId: 'f-thesis', folder: true, fresh: true })
  expect(result.current.title).toBe('New chat')

  act(() => result.current.own!.onTitle(first.id, 'Literature'))
  expect(result.current.title).toBe('Literature')
  act(() => result.current.own!.create())
  expect(openPage.mock.lastCall![0]).toMatchObject({ documentId: 'f-thesis', folder: true })
  expect(openPage.mock.lastCall![0].id).not.toBe(first.id)

  // Beside a note, creating a new chat keeps the folder too.
  show({ page: undefined })
  act(() => result.current.keepBeside({ id: first.id, documentId: 'f-thesis', folder: true }))
  act(() => result.current.beside!.create())
  expect(result.current.beside).toMatchObject({ documentId: 'f-thesis', folder: true, fresh: true })
})
