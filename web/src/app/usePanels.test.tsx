// @vitest-environment jsdom
import { act, useState } from 'react'
import { expect, it, vi } from 'vitest'
import type { Document } from '../api'
import { renderHook } from '../ui/testing'
import { parsePreferences } from './preferences'
import { usePanels } from './usePanels'
import type { Screen } from './useScreen'

const doc = { id: 'note', kind: 'note' } as Document
const refocus = vi.fn()
const wide: Screen = { small: false, narrow: false, touch: false, dark: false }

interface Around {
  chatBeside?: boolean
  chatStays?: boolean
  hasNote?: boolean
  docId?: string
}

function open({ chatBeside = false, ...rest }: Partial<Screen> & Around, start = {}) {
  return renderHook(
    ({ chatBeside = false, chatStays, hasNote = true, docId = 'note', ...screen }: Screen & Around) => {
      const [prefs, setPrefs] = useState(() => parsePreferences(start, true))
      const update = (change: object) => setPrefs((previous) => ({ ...previous, ...change }))
      const page = { doc: hasNote ? { ...doc, id: docId } : null, chatBeside, chatStays }
      return { ...usePanels({ ...page, prefs, update, screen, refocus }), prefs }
    },
    { ...wide, ...rest, chatBeside },
  )
}

it('shows the tree, the contents and a side panel together on a wide screen', () => {
  const { result, unmount } = open({ chatBeside: true })
  act(() => result.current.showSide('Chat'))
  act(() => result.current.showOutline(true))
  expect(result.current).toMatchObject({ tree: true, side: 'Chat', outline: true })
  act(() => result.current.makeRoom())
  expect(result.current.side).toBe('Chat')
  unmount()
})

it('shows the tree or a side panel when there is room for one', () => {
  const { result, unmount } = open({ narrow: true })
  act(() => result.current.showSide('History'))
  expect(result.current.tree).toBe(false)
  act(() => result.current.showTree(true))
  expect(result.current).toMatchObject({ tree: true, side: null })
  unmount()
})

it('shows one panel at a time on a small screen, and none over a new page', () => {
  const { result, unmount } = open({ small: true, narrow: true })
  expect(result.current.tree).toBe(false)
  act(() => result.current.showOutline(true))
  act(() => result.current.showSide('Chat'))
  expect(result.current).toMatchObject({ side: 'Chat', outline: false })
  act(() => result.current.showTree(true))
  expect(result.current).toMatchObject({ tree: true, side: null })
  act(() => result.current.showSide('Comments'))
  act(() => result.current.makeRoom())
  expect(result.current).toMatchObject({ tree: false, side: null, outline: false })
  unmount()
})

it('closes the topmost panel, and says when there is none', () => {
  const { result, unmount } = open({ small: true, narrow: true })
  let closed = false
  const close = () => act(() => void (closed = result.current.closeTop()))
  act(() => result.current.showTree(true))
  refocus.mockClear()
  close()
  expect(result.current.tree).toBe(false)
  expect(refocus).toHaveBeenCalledTimes(1)
  act(() => result.current.showSide('Chat'))
  refocus.mockClear()
  close()
  expect(result.current.side).toBe(null)
  expect(refocus).toHaveBeenCalledTimes(1)
  expect(closed).toBe(true)
  act(() => result.current.showOutline(true))
  close()
  expect(result.current.outline).toBe(false)
  expect(closed).toBe(true)
  close()
  expect(closed).toBe(false)
  unmount()
})

it('gives the focus back once the version over the note is gone', () => {
  const { result, unmount } = open({})
  act(() => result.current.showSide('History'))
  let shown = result.current.side
  refocus.mockImplementationOnce(() => (shown = result.current.side))
  act(() => result.current.showSide(null))
  expect(shown).toBe(null)
  unmount()
})

it('gives the focus back to the note when the tree beside it closes', () => {
  const { result, unmount } = open({})
  refocus.mockClear()
  act(() => result.current.showTree(false))
  expect(result.current.tree).toBe(false)
  expect(refocus).toHaveBeenCalledTimes(1)
  act(() => result.current.showTree(true))
  expect(refocus).toHaveBeenCalledTimes(1)
  unmount()
})

it('leaves the focus in a field of the page when the tree closes', () => {
  const { result, unmount } = open({})
  const title = document.body.appendChild(document.createElement('input'))
  title.focus()
  refocus.mockClear()
  act(() => result.current.showTree(false))
  expect(refocus).not.toHaveBeenCalled()
  title.remove()
  unmount()
})

it('has no drawer any more in a window that got larger', () => {
  const { result, rerender } = open({ small: true, narrow: true })
  act(() => result.current.showOutline(true))
  act(() => result.current.showTree(true))
  rerender({ ...wide, chatBeside: false })
  expect(result.current).toMatchObject({ tree: true, outline: true })
  let closed = true
  act(() => void (closed = result.current.closeTop()))
  expect(closed).toBe(false)
})

it('keeps the contents beside the page of a large screen', () => {
  const { result, unmount } = open({ small: false, narrow: false })
  act(() => result.current.showOutline(true))
  let closed = true
  act(() => void (closed = result.current.closeTop()))
  expect(closed).toBe(false)
  expect(result.current.outline).toBe(true)
  unmount()
})

it('shows the open chat only beside a note that has it there', () => {
  const { result, rerender } = open({})
  act(() => result.current.showSide('Chat'))
  // A new note has its chat at the bottom.
  rerender({ ...wide, chatBeside: false })
  expect(result.current.side).toBe(null)
  rerender({ ...wide, chatBeside: true })
  expect(result.current.side).toBe('Chat')
  rerender({ ...wide, chatBeside: false })
  act(() => result.current.showSide('Comments'))
  expect(result.current.side).toBe('Comments')
})

it('neither starts a small screen with the contents over the note, nor closes them elsewhere', () => {
  const { result } = open({ small: true, narrow: true }, { outline: true })
  expect(result.current.outline).toBe(false)
  act(() => result.current.showOutline(true))
  expect(result.current.outline).toBe(true)
  act(() => result.current.closeSheet())
  expect(result.current.outline).toBe(false)
  expect(result.current.prefs.outline).toBe(true)
})

it('has only the chat beside a file that is no note, if that chat stays', () => {
  const { result, rerender, unmount } = open({ chatBeside: true, chatStays: true })
  act(() => result.current.showSide('Chat'))
  rerender({ ...wide, chatBeside: true, chatStays: true, hasNote: false })
  expect(result.current.side).toBe('Chat')
  act(() => result.current.showSide('Comments'))
  expect(result.current.side).toBeNull()
  act(() => result.current.showSide('Chat'))
  rerender({ ...wide, chatBeside: true, hasNote: false })
  expect(result.current.side).toBeNull()
  // A small screen has no room for both.
  rerender({ ...wide, small: true, chatBeside: true, chatStays: true, hasNote: false })
  expect(result.current.side).toBeNull()
  unmount()
})

it('opens the chat sidebar immediately on load when the note saved it beside, and respects close', () => {
  const { result, rerender, unmount } = open({ chatBeside: true, docId: 'a' })
  expect(result.current.side).toBe('Chat')
  // Closing on this note keeps it closed while staying on it.
  act(() => result.current.showSide(null))
  expect(result.current.side).toBeNull()
  // Switching to a bottom-chat note stays closed, and returning to a sidebar-chat note reopens it.
  rerender({ ...wide, chatBeside: false, docId: 'b' })
  expect(result.current.side).toBeNull()
  rerender({ ...wide, chatBeside: true, docId: 'a' })
  expect(result.current.side).toBe('Chat')
  // Minimized, disabled AI, or small screens do not auto-open the sidebar chat.
  unmount()
  const minimized = open({ chatBeside: true, docId: 'a' }, { chatMinimized: true })
  expect(minimized.result.current.side).toBeNull()
  minimized.unmount()
  const small = open({ small: true, narrow: true, chatBeside: true, docId: 'a' })
  expect(small.result.current.side).toBeNull()
  small.unmount()
  const narrow = open({ narrow: true, chatBeside: true, docId: 'a' })
  expect(narrow.result.current.side).toBe('Chat')
  act(() => narrow.result.current.showTree(true))
  expect(narrow.result.current).toMatchObject({ tree: true, side: null })
  narrow.unmount()
})

it('keeps the tree that was opened in a narrow window while the owner goes through notes', () => {
  const beside = { ...wide, narrow: true, chatBeside: true }
  const { result, rerender, unmount } = open({ ...beside, docId: 'a' })
  act(() => result.current.showTree(true))
  for (const docId of ['b', 'c', 'a']) {
    rerender({ ...beside, docId })
    expect(result.current).toMatchObject({ tree: true, side: null })
  }
  // With more room, both are there.
  rerender({ ...beside, narrow: false, docId: 'a' })
  expect(result.current).toMatchObject({ tree: true, side: 'Chat' })
  rerender({ ...beside, docId: 'a' })
  act(() => result.current.showSide('Chat'))
  expect(result.current).toMatchObject({ tree: false, side: 'Chat' })
  act(() => result.current.showTree(true))
  act(() => result.current.showTree(false))
  rerender({ ...beside, docId: 'b' })
  expect(result.current).toMatchObject({ tree: false, side: 'Chat' })
  unmount()
})
