// @vitest-environment jsdom
import { act, useImperativeHandle, useRef, type Ref } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '../ui/testing'
import { useTreeScroll } from './useTreeScroll'

interface HarnessHandle {
  panToRow: (row: HTMLElement | null) => void
  nudge: (dir: -1 | 1) => void
  measure: () => void
}

function Harness({
  ref,
  rootKey = '',
  shown = true,
}: {
  ref?: Ref<HarnessHandle>
  rootKey?: string
  shown?: boolean
}) {
  const shell = useRef<HTMLDivElement>(null)
  const view = useRef<HTMLDivElement>(null)
  const treeWrap = useRef<HTMLDivElement>(null)
  const scroll = useTreeScroll({ view, shell, treeWrap, rootKey, shown })
  useImperativeHandle(ref, () => scroll, [scroll])
  return (
    <div ref={shell} className="fn-view-shell">
      <div ref={view} className="fn-view fn-files-view">
        <div ref={treeWrap} className="fn-tree-wrap">
          <div className="fn-item" data-row="shallow" style={{ paddingInlineStart: '6px' }}>
            <span className="fn-label">Short</span>
          </div>
          <div className="fn-item" data-row="deep" style={{ paddingInlineStart: '110px' }}>
            <span className="fn-label">Deeply Nested Very Long Folder Name</span>
          </div>
        </div>
      </div>
    </div>
  )
}

function setMetrics(el: HTMLElement, metrics: { clientWidth?: number; scrollWidth?: number }) {
  if (metrics.clientWidth !== undefined) {
    Object.defineProperty(el, 'clientWidth', { value: metrics.clientWidth, configurable: true })
  }
  if (metrics.scrollWidth !== undefined) {
    Object.defineProperty(el, 'scrollWidth', { value: metrics.scrollWidth, configurable: true })
  }
}

function mockRowLayout(
  row: HTMLElement,
  { top, bottom, indent, labelWidth }: { top: number; bottom: number; indent: number; labelWidth: number },
) {
  row.getBoundingClientRect = () =>
    ({ top, bottom, left: 0, right: 420, width: 420, height: bottom - top }) as DOMRect
  const label = row.querySelector<HTMLElement>('.fn-label')!
  const lead = indent + 38
  label.getBoundingClientRect = () =>
    ({
      top,
      bottom,
      left: lead,
      right: lead + labelWidth,
      width: labelWidth,
      height: bottom - top,
    }) as DOMRect
  Object.defineProperty(label, 'scrollWidth', { value: labelWidth, configurable: true })
}

let resizeCallbacks: ResizeObserverCallback[] = []

beforeEach(() => {
  resizeCallbacks = []
  vi.useFakeTimers()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: ResizeObserverCallback) {
        resizeCallbacks.push(cb)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useTreeScroll', () => {
  it('syncs --view-w, edge classes, and swipe-ignore only while overflowing', () => {
    const handle = { current: null as HarnessHandle | null }
    const { host, unmount } = render(<Harness ref={handle} />)
    const shell = host.querySelector<HTMLElement>('.fn-view-shell')!
    const view = host.querySelector<HTMLElement>('.fn-view')!
    const wrap = host.querySelector<HTMLElement>('.fn-tree-wrap')!

    setMetrics(view, { clientWidth: 240, scrollWidth: 240 })
    act(() => handle.current!.measure())
    expect(view.style.getPropertyValue('--view-w')).toBe('240px')
    expect(shell.classList.contains('has-overflow')).toBe(false)
    expect(shell.classList.contains('has-left')).toBe(false)
    expect(shell.classList.contains('has-right')).toBe(false)
    expect(wrap.hasAttribute('data-base-ui-swipe-ignore')).toBe(false)

    setMetrics(view, { clientWidth: 240, scrollWidth: 420 })
    act(() => handle.current!.measure())
    expect(shell.classList.contains('has-overflow')).toBe(true)
    expect(shell.classList.contains('has-left')).toBe(false)
    expect(shell.classList.contains('has-right')).toBe(true)
    expect(wrap.hasAttribute('data-base-ui-swipe-ignore')).toBe(true)

    view.scrollLeft = 180
    act(() => void view.dispatchEvent(new Event('scroll')))
    expect(shell.classList.contains('has-left')).toBe(true)
    expect(shell.classList.contains('has-right')).toBe(false)
    unmount()
  })

  it('handles Shift+Wheel horizontal scroll and edge nudges', () => {
    const handle = { current: null as HarnessHandle | null }
    const { host, unmount } = render(<Harness ref={handle} />)
    const view = host.querySelector<HTMLElement>('.fn-view')!
    setMetrics(view, { clientWidth: 200, scrollWidth: 450 })
    const scrollBy = vi.fn(({ left }: ScrollToOptions) => {
      view.scrollLeft += left ?? 0
    })
    view.scrollBy = scrollBy as HTMLElement['scrollBy']

    const plain = new WheelEvent('wheel', { deltaY: 60, cancelable: true })
    view.dispatchEvent(plain)
    expect(view.scrollLeft).toBe(0)
    expect(plain.defaultPrevented).toBe(false)

    const shifted = new WheelEvent('wheel', { deltaY: 60, shiftKey: true, cancelable: true })
    view.dispatchEvent(shifted)
    expect(view.scrollLeft).toBe(60)
    expect(shifted.defaultPrevented).toBe(true)

    act(() => handle.current!.nudge(1))
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 130, behavior: 'auto' })
    act(() => handle.current!.nudge(-1))
    expect(scrollBy).toHaveBeenLastCalledWith({ left: -130, behavior: 'auto' })
    unmount()
  })

  it('auto-pans horizontally to deeply nested rows and returns to 0 on shallow rows', () => {
    const handle = { current: null as HarnessHandle | null }
    const { host, unmount } = render(<Harness ref={handle} />)
    const view = host.querySelector<HTMLElement>('.fn-view')!
    const shallow = host.querySelector<HTMLElement>('[data-row="shallow"]')!
    const deep = host.querySelector<HTMLElement>('[data-row="deep"]')!
    setMetrics(view, { clientWidth: 240, scrollWidth: 420 })
    view.scrollTo = vi.fn(({ left }: ScrollToOptions) => {
      if (left !== undefined) view.scrollLeft = left
    }) as HTMLElement['scrollTo']
    mockRowLayout(shallow, { top: 0, bottom: 35, indent: 6, labelWidth: 48 })
    mockRowLayout(deep, { top: 36, bottom: 71, indent: 110, labelWidth: 250 })

    // Deep row has indent 110 -> pans to 110 - 18 = 92 so icon + title start stay in view.
    act(() => handle.current!.panToRow(deep))
    expect(view.scrollLeft).toBe(92)

    // Shallow row fits inside 240px -> returns cleanly to 0.
    act(() => handle.current!.panToRow(shallow))
    expect(view.scrollLeft).toBe(0)
    unmount()
  })

  it('returns horizontally after vertically scrolling into shallow rows and resets on root switch', () => {
    const handle = { current: null as HarnessHandle | null }
    const { host, rerender, unmount } = render(<Harness ref={handle} rootKey="" />)
    const view = host.querySelector<HTMLElement>('.fn-view')!
    const shallow = host.querySelector<HTMLElement>('[data-row="shallow"]')!
    const deep = host.querySelector<HTMLElement>('[data-row="deep"]')!
    setMetrics(view, { clientWidth: 240, scrollWidth: 420 })
    view.getBoundingClientRect = () =>
      ({ top: 0, bottom: 200, left: 0, right: 240, width: 240, height: 200 }) as DOMRect
    view.scrollTo = vi.fn(({ left }: ScrollToOptions) => {
      if (left !== undefined) view.scrollLeft = left
    }) as HTMLElement['scrollTo']
    // Shallow row is in view; deep row is far below the fold.
    mockRowLayout(shallow, { top: 10, bottom: 45, indent: 6, labelWidth: 48 })
    mockRowLayout(deep, { top: 500, bottom: 535, indent: 110, labelWidth: 250 })

    view.scrollLeft = 100
    act(() => void view.dispatchEvent(new Event('scroll')))
    view.scrollTop = 40
    act(() => void view.dispatchEvent(new Event('scroll')))
    act(() => void vi.advanceTimersByTime(250))
    expect(view.scrollLeft).toBe(0)

    // Switching rootKey resets scrollTop and scrollLeft immediately.
    view.scrollTop = 120
    view.scrollLeft = 75
    rerender(<Harness ref={handle} rootKey="f-rel" />)
    expect(view.scrollTop).toBe(0)
    expect(view.scrollLeft).toBe(0)
    unmount()
  })
})
