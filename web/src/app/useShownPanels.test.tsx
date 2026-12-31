// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { renderHook } from '../ui/testing'
import type { RightPanel } from './panels'
import { useShownPanels } from './useShownPanels'

it('keeps the chat panel still on initial load and note switches, and animates user toggles', () => {
  const frames: FrameRequestCallback[] = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb))
  const flush = () =>
    act(() => {
      while (frames.length) frames.shift()!(0)
    })

  const { result, rerender, unmount } = renderHook(
    ({ side, noteKey }: { side: RightPanel | null; noteKey: string }) =>
      useShownPanels({ side, outline: false }, { small: false, hasNote: !!noteKey, noteKey }),
    { side: 'Chat', noteKey: 'note-a' },
  )
  // Initial load with docked chat is still (no opening animation).
  expect(result.current.chatStill).toBe(true)
  flush()
  expect(result.current.chatStill).toBe(false)

  // User closes chat on the same note -> animates.
  rerender({ side: null, noteKey: 'note-a' })
  expect(result.current.chatStill).toBe(false)

  // Switching to another note whose chat is docked -> still again (no opening animation).
  rerender({ side: 'Chat', noteKey: 'note-b' })
  expect(result.current.chatStill).toBe(true)

  // User immediately toggles chat on the same note even before frames settle -> animates.
  rerender({ side: null, noteKey: 'note-b' })
  expect(result.current.chatStill).toBe(false)

  unmount()
  vi.restoreAllMocks()
})
