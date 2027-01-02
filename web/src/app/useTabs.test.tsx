// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Entry } from '../api'
import { render } from '../ui/testing'
import { useTabs } from './useTabs'

const note = (id: string, path = `${id}.md`, deleted = false): Entry => ({
  id,
  path,
  kind: 'note',
  revision: 1,
  hash: '',
  size: 1,
  deleted,
})

afterEach(() => {
  localStorage.clear()
})

function mount(initialEntries: Entry[], initialActive?: string) {
  let state!: ReturnType<typeof useTabs>
  function Harness({ entries, active }: { entries: Entry[]; active?: string }) {
    state = useTabs(entries, active)
    return null
  }
  const view = render(<Harness entries={initialEntries} active={initialActive} />)
  return {
    get current() {
      return state
    },
    update(entries: Entry[], active?: string) {
      view.rerender(<Harness entries={entries} active={active} />)
    },
  }
}

describe('useTabs', () => {
  const a = note('a', 'Trips/Alpine.md')
  const b = note('b', 'Trips/Getting there.md')
  const c = note('c', 'Work/Plan.md')
  const all = [a, b, c]

  it('starts with the active note and replaces it in place on ordinary navigation', () => {
    const h = mount(all, 'a')
    expect(h.current.tabs.map((t) => t.id)).toEqual(['a'])

    h.update(all, 'b')
    expect(h.current.tabs.map((t) => t.id)).toEqual(['b'])
  })

  it('adds a new tab after the active one when openAsNewTab is called, and avoids duplicates', () => {
    const h = mount(all, 'a')
    act(() => h.current.openAsNewTab())
    h.update(all, 'b')
    expect(h.current.tabs.map((t) => t.id)).toEqual(['a', 'b'])

    // Switching back to an already open tab keeps both in order.
    h.update(all, 'a')
    expect(h.current.tabs.map((t) => t.id)).toEqual(['a', 'b'])

    // Opening a third note in a new tab inserts it right after the active tab.
    act(() => h.current.openAsNewTab())
    h.update(all, 'c')
    expect(h.current.tabs.map((t) => t.id)).toEqual(['a', 'c', 'b'])
  })

  it('closes tabs and returns the right or left neighbor when closing the active tab', () => {
    const h = mount(all, 'a')
    act(() => h.current.openAsNewTab())
    h.update(all, 'b')
    act(() => h.current.openAsNewTab())
    h.update(all, 'c')
    expect(h.current.tabs.map((t) => t.id)).toEqual(['a', 'b', 'c'])

    // Closing an inactive tab returns undefined.
    let next: string | undefined
    act(() => {
      next = h.current.close('a')
    })
    expect(next).toBeUndefined()
    expect(h.current.tabs.map((t) => t.id)).toEqual(['b', 'c'])

    // Closing the active last tab falls back to its left neighbor.
    act(() => {
      next = h.current.close('c')
    })
    expect(next).toBe('b')
    h.update(all, 'b')
    expect(h.current.tabs.map((t) => t.id)).toEqual(['b'])

    // Cannot close the last remaining tab.
    act(() => {
      next = h.current.close('b')
    })
    expect(next).toBeUndefined()
    expect(h.current.tabs.map((t) => t.id)).toEqual(['b'])
  })

  it('supports closeOthers and closeRight', () => {
    const h = mount(all, 'a')
    act(() => h.current.openAsNewTab())
    h.update(all, 'b')
    act(() => h.current.openAsNewTab())
    h.update(all, 'c')

    let fallback: string | undefined
    act(() => {
      fallback = h.current.closeRight('a')
    })
    expect(fallback).toBe('a')
    h.update(all, 'a')
    expect(h.current.tabs.map((t) => t.id)).toEqual(['a'])

    act(() => h.current.openAsNewTab())
    h.update(all, 'b')
    act(() => h.current.closeOthers('b'))
    h.update(all, 'b')
    expect(h.current.tabs.map((t) => t.id)).toEqual(['b'])
  })

  it('prunes deleted entries automatically', () => {
    const h = mount(all, 'a')
    act(() => h.current.openAsNewTab())
    h.update(all, 'b')
    expect(h.current.tabs.map((t) => t.id)).toEqual(['a', 'b'])

    h.update([note('a', 'Trips/Alpine.md', true), b, c], 'b')
    expect(h.current.tabs.map((t) => t.id)).toEqual(['b'])
  })
})
