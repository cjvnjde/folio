// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { renderHook } from '../ui/testing'
import { useOwnChat } from './useOwnChat'

const focus = vi.fn()
const openPage = vi.fn(async (_: string) => true)
beforeEach(() => {
  localStorage.clear()
  focus.mockClear()
  openPage.mockClear()
})

function ownChat() {
  const props = {
    enabled: true,
    newKey: 'new',
    page: '',
    openPage,
    focus,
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

it('has no name for a chat from another device until that is known', () => {
  const { result, show } = ownChat()
  show({ page: 'c' })
  expect(result.current.title).toBe('')
  act(() => result.current.own!.onTitle('c', ''))
  expect(result.current.title).toBe('New chat')
  act(() => result.current.own!.onTitle('c', 'Films'))
  expect(result.current.title).toBe('Films')
})

it('is only there on its page, and while the assistant is on', () => {
  const { result, show } = ownChat()
  expect(result.current.own).toBeUndefined()
  show({ page: 'c' })
  expect(result.current.own).toMatchObject({ id: 'c' })
  show({ page: 'c', enabled: false })
  expect(result.current.own).toBeUndefined()
})
