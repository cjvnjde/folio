// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { renderHook } from '../ui/testing'
import { useOwnChat } from './useOwnChat'

const focus = vi.fn()
const showPanel = vi.fn()
const openPage = vi.fn(async (_: string) => true)
beforeEach(() => {
  localStorage.clear()
  focus.mockClear()
  showPanel.mockClear()
  openPage.mockClear()
})

function ownChat() {
  const props = {
    enabled: true,
    newKey: 'new',
    page: '',
    openPage,
    panel: null as HTMLElement | null,
    showPanel,
    beside: async () => true,
    focus,
    remove: () => {},
  }
  const hook = renderHook(useOwnChat, props)
  return { ...hook, show: (change: Partial<typeof props>) => hook.rerender({ ...props, ...change }) }
}

it('goes back to a new chat until something was said in it', async () => {
  const { result, show } = ownChat()
  await act(() => result.current.create())
  const first = openPage.mock.lastCall![0]
  await act(() => result.current.create())
  expect(openPage.mock.lastCall![0]).toBe(first)
  expect(focus).not.toHaveBeenCalled()

  show({ page: first })
  expect(result.current.title).toBe('New chat')
  await act(() => result.current.create())
  expect(focus).toHaveBeenCalledOnce()

  act(() => result.current.own!.onTitle(first, 'Films'))
  expect(result.current.title).toBe('Films')
  await act(() => result.current.create())
  expect(openPage.mock.lastCall![0]).not.toBe(first)
})

it('moves a chat into the panel and out of it', async () => {
  const { result, show } = ownChat()
  const panel = document.createElement('aside')
  show({ page: 'c' })
  expect(result.current.own).toMatchObject({ id: 'c', docked: false })
  await act(async () => result.current.own!.move!())
  expect(showPanel).toHaveBeenLastCalledWith(true)
  show({ panel })
  expect(result.current.own).toMatchObject({ id: 'c', docked: true, host: panel })
  await act(async () => result.current.own!.move!())
  expect(openPage).toHaveBeenLastCalledWith('c')
  expect(showPanel).toHaveBeenLastCalledWith(false)
})

it('gives the panel back to the chat of the note', async () => {
  const { result, show } = ownChat()
  const panel = document.createElement('aside')
  show({ page: 'c' })
  await act(async () => result.current.own!.move!())
  show({ panel })
  act(() => result.current.showNoteChat())
  expect(result.current.own).toBeUndefined()
  // Neither is there one while the assistant is off.
  show({ page: 'c', enabled: false })
  expect(result.current.own).toBeUndefined()
})
