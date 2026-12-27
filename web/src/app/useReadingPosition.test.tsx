// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { EditorHandle } from '../editor/types'
import { renderHook } from '../ui/testing'
import { useReadingPosition } from './useReadingPosition'

const restorePlace = vi.fn<EditorHandle['restorePlace']>()
const place = { at: 500, gap: -20 }
const editor = { current: { restorePlace } as Partial<EditorHandle> as EditorHandle }
const open = (id?: string) =>
  renderHook((id?: string) => useReadingPosition({ id, storageKey: 'test.', editor, jumpTo: vi.fn() }), id)
const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))

beforeEach(() => {
  localStorage.clear()
  restorePlace.mockClear()
})

it('opens a note where it was left', async () => {
  const { result, rerender } = open('a')
  await frame()
  expect(restorePlace).not.toHaveBeenCalled()
  result.current.onScroll(place)
  rerender('b')
  await frame()
  expect(restorePlace).not.toHaveBeenCalled()
  rerender('a')
  await frame()
  expect(restorePlace).toHaveBeenLastCalledWith(place)
})

it('keeps the place of a note that is left before it is drawn', async () => {
  const first = open('a')
  first.result.current.onScroll(place)
  first.unmount()
  // After a reload, for example with Back twice.
  const { rerender } = open('a')
  rerender('b')
  await frame()
  rerender('a')
  await frame()
  expect(restorePlace).toHaveBeenLastCalledWith(place)
})

it.each(['reloads', 'is put away by a phone'])(
  'keeps the place of the open note when the page %s',
  async (how) => {
    const { result } = open('a')
    await frame()
    result.current.onScroll(place)
    if (how === 'reloads') window.dispatchEvent(new Event('pagehide'))
    else {
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      document.dispatchEvent(new Event('visibilitychange'))
      hidden.mockRestore()
    }
    open('a')
    await frame()
    expect(restorePlace).toHaveBeenLastCalledWith(place)
  },
)

it('opens a note at its top after it was left there', async () => {
  const first = open('a')
  first.result.current.onScroll(place)
  first.result.current.onScroll()
  first.unmount()
  open('a')
  await frame()
  expect(restorePlace).not.toHaveBeenCalled()
})
