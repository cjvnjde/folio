// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { EditorHandle } from '../editor/types'
import { readState } from '../sync/appState'
import { fromDevice } from '../sync/testing'
import { renderHook } from '../ui/testing'
import { useReadingPosition } from './useReadingPosition'

const restorePlace = vi.fn<EditorHandle['restorePlace']>()
const showPlace = vi.fn<EditorHandle['showPlace']>()
const place = { at: 500, gap: -20 }
const further = { at: 900, gap: 0 }
const editor = { current: { restorePlace, showPlace } as Partial<EditorHandle> as EditorHandle }
const open = (id?: string) =>
  renderHook((id?: string) => useReadingPosition({ id, text: '', editor, jumpTo: vi.fn() }), id)
/** The owner reads on another device, and this one hears of it. */
const readThere = (id: string, place?: object) =>
  act(() => fromDevice({ name: 'scroll', entry: id, value: place && JSON.stringify(place) }))
/** The page was hidden and is there again, as when the owner takes up the device. */
const comeBack = () => act(() => void document.dispatchEvent(new Event('visibilitychange')))
const touch = () => act(() => void window.dispatchEvent(new Event('wheel')))
const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))

beforeEach(() => {
  localStorage.clear()
  restorePlace.mockClear()
  showPlace.mockClear()
  comeBack()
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

it('keeps the place once the reader rests', async () => {
  const { result } = open('a')
  await frame()
  vi.useFakeTimers()
  result.current.onScroll(place)
  vi.advanceTimersByTime(300)
  result.current.onScroll(further)
  vi.advanceTimersByTime(400)
  expect(readState('scroll:a')).toBeUndefined()
  vi.advanceTimersByTime(100)
  expect(readState('scroll:a')).toEqual(further)
  vi.useRealTimers()
})

it('goes on where the owner stopped on another device', async () => {
  open('a')
  await frame()
  await readThere('a', place)
  expect(showPlace).toHaveBeenLastCalledWith(place)
  await readThere('a')
  expect(showPlace).toHaveBeenLastCalledWith({ at: 0, gap: 0 })
})

it('leaves the text where it is while the owner reads here', async () => {
  const { rerender } = open('a')
  await frame()
  touch()
  await readThere('a', place)
  expect(showPlace).not.toHaveBeenCalled()
  // It counts once they take up this device again.
  comeBack()
  await readThere('a', further)
  expect(showPlace).toHaveBeenLastCalledWith(further)
  // The editor still has the notes that were open before, at their places here.
  rerender('b')
  await frame()
  await readThere('a', place)
  rerender('a')
  await frame()
  expect(showPlace).toHaveBeenLastCalledWith(place)
  expect(showPlace).toHaveBeenCalledTimes(2)
})

it('goes along with the owner while the page is hidden', async () => {
  const { result } = open('a')
  await frame()
  touch()
  result.current.onScroll(place)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  comeBack()
  // The server has the place now.
  await act(() => fromDevice())
  await readThere('a', further)
  expect(showPlace).toHaveBeenLastCalledWith(further)
  hidden.mockRestore()
})

it('goes along with the owner when nobody touched this device for a while', async () => {
  open('a')
  await frame()
  touch()
  const now = Date.now()
  const later = vi.spyOn(Date, 'now').mockReturnValue(now + 30_000)
  await readThere('a', place)
  expect(showPlace).not.toHaveBeenCalled()
  later.mockReturnValue(now + 61_000)
  await readThere('a', further)
  expect(showPlace).toHaveBeenLastCalledWith(further)
  later.mockRestore()
})

it('does not go back on what another device chose since the reader rested', async () => {
  const { result, unmount } = open('a')
  await frame()
  touch()
  result.current.onScroll(place)
  window.dispatchEvent(new Event('pagehide'))
  await act(() => fromDevice())
  await readThere('a', further)
  expect(showPlace).not.toHaveBeenCalled()
  unmount()
  expect(readState('scroll:a')).toEqual(further)
})

it('does not take its own way to a place for the reader', async () => {
  const { result, rerender } = open('a')
  await frame()
  await readThere('a', place)
  // The page is still too short on this screen.
  result.current.onScroll(further)
  rerender('b')
  expect(readState('scroll:a')).toEqual(place)
  rerender('a')
  await frame()
  touch()
  result.current.onScroll(further)
  rerender('b')
  expect(readState('scroll:a')).toEqual(further)
})

it('finds the place again in the text that arrives after the note opens', async () => {
  await readThere('a', place)
  const { rerender } = renderHook<string, unknown>(
    (text) => useReadingPosition({ id: 'a', text, editor, jumpTo: vi.fn() }),
    'Old',
  )
  await frame()
  expect(restorePlace).toHaveBeenLastCalledWith(place)
  rerender('Old and new')
  expect(showPlace).toHaveBeenLastCalledWith(place)
  touch()
  rerender('Old, new and mine')
  expect(showPlace).toHaveBeenCalledTimes(1)
})
