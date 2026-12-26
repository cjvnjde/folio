// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { EditorHandle } from '../editor/types'
import { renderHook } from '../ui/testing'
import { useReadingPosition } from './useReadingPosition'

const restoreScroll = vi.fn<EditorHandle['restoreScroll']>()
const editor = { current: { restoreScroll } as Partial<EditorHandle> as EditorHandle }
const open = (id?: string) =>
  renderHook((id?: string) => useReadingPosition({ id, storageKey: 'test.', editor, jumpTo: vi.fn() }), id)
const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))

beforeEach(() => {
  localStorage.clear()
  restoreScroll.mockClear()
})

it('opens a note where it was left', async () => {
  const { result, rerender } = open('a')
  await frame()
  expect(restoreScroll).toHaveBeenLastCalledWith(0)
  result.current.onScroll(500)
  rerender('b')
  await frame()
  expect(restoreScroll).toHaveBeenLastCalledWith(0)
  rerender('a')
  await frame()
  expect(restoreScroll).toHaveBeenLastCalledWith(500)
})

it('keeps the place of a note that is left before it is drawn', async () => {
  const first = open('a')
  first.result.current.onScroll(500)
  first.unmount()
  // After a reload, for example with Back twice.
  const { rerender } = open('a')
  rerender('b')
  await frame()
  rerender('a')
  await frame()
  expect(restoreScroll).toHaveBeenLastCalledWith(500)
})

it.each(['reloads', 'is put away by a phone'])(
  'keeps the place of the open note when the page %s',
  async (how) => {
    const { result } = open('a')
    await frame()
    result.current.onScroll(500)
    if (how === 'reloads') window.dispatchEvent(new Event('pagehide'))
    else {
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      document.dispatchEvent(new Event('visibilitychange'))
      hidden.mockRestore()
    }
    open('a')
    await frame()
    expect(restoreScroll).toHaveBeenLastCalledWith(500)
  },
)
