// @vitest-environment jsdom
import { act, useRef, useState } from 'react'
import { ContextMenu } from '@base-ui/react/context-menu'
import { Drawer } from '@base-ui/react/drawer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RowMenu } from './RowMenu'
import { render } from './testing'

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('CSS', { escape: (text: string) => text })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function touchEvent(type: string, target: EventTarget, count: number, cancelable = true) {
  const event = new Event(type, { bubbles: true, cancelable })
  const touches = Array.from({ length: count }, (_, id) => ({
    identifier: id,
    target,
    clientX: 10,
    clientY: 10,
  }))
  Object.defineProperty(event, 'touches', { value: touches })
  return event
}

function Harness({
  onRowClick,
  onDrawerClose,
}: {
  onRowClick: (id: string) => void
  onDrawerClose: () => void
}) {
  const list = useRef<HTMLDivElement>(null)
  const [context, setContext] = useState('')
  const [drawerOpen, setDrawerOpen] = useState(true)
  return (
    <Drawer.Root
      open={drawerOpen}
      modal={false}
      onOpenChange={(open) => {
        setDrawerOpen(open)
        if (!open) onDrawerClose()
      }}
    >
      <Drawer.Portal keepMounted>
        <Drawer.Backdrop className="veil" />
        <Drawer.Viewport className="drawer">
          <Drawer.Popup className="navigation">
            <RowMenu
              list={list}
              row="entry"
              open={context}
              onOpen={(id) => {
                setContext(id)
                return true
              }}
              onClose={() => setContext('')}
              items={<ContextMenu.Item>Rename</ContextMenu.Item>}
            >
              <button type="button" data-entry="a" onClick={() => onRowClick('a')}>
                Note A
              </button>
              <button type="button" data-entry="b" onClick={() => onRowClick('b')}>
                Note B
              </button>
            </RowMenu>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  )
}

const menu = () => document.querySelector<HTMLElement>('[role="menu"][data-open]')
const backdrop = () => document.querySelector<HTMLElement>('.context-backdrop')
const row = (id: string) => document.querySelector<HTMLElement>(`[data-entry="${id}"]`)!

it('closes a touch-opened context menu on a backdrop tap without clicking underneath', () => {
  vi.useFakeTimers()
  const onRowClick = vi.fn()
  const onDrawerClose = vi.fn()
  render(<Harness onRowClick={onRowClick} onDrawerClose={onDrawerClose} />)

  // Long press Note A to open the context menu, then lift the finger.
  act(() => {
    row('a').dispatchEvent(touchEvent('touchstart', row('a'), 1))
    vi.advanceTimersByTime(550)
  })
  expect(menu()).toBeTruthy()
  expect(backdrop()).toBeTruthy()

  // Lifting the long-press finger on the row leaves the menu open.
  act(() => {
    row('a').dispatchEvent(touchEvent('touchend', row('a'), 0))
  })
  expect(menu()).toBeTruthy()

  // Tapping the backdrop immediately (< 500ms after open) closes the menu and cancels default.
  const end = touchEvent('touchend', backdrop()!, 0)
  act(() => {
    backdrop()!.dispatchEvent(touchEvent('touchstart', backdrop()!, 1))
    backdrop()!.dispatchEvent(end)
  })
  expect(end.defaultPrevented).toBe(true)
  expect(menu()).toBeNull()
  expect(onRowClick).not.toHaveBeenCalled()
  expect(onDrawerClose).not.toHaveBeenCalled()
})

it('absorbs a late click when touchend is not cancelable', () => {
  vi.useFakeTimers()
  const onRowClick = vi.fn()
  const onDrawerClose = vi.fn()
  render(<Harness onRowClick={onRowClick} onDrawerClose={onDrawerClose} />)

  act(() => {
    row('a').dispatchEvent(touchEvent('touchstart', row('a'), 1))
    vi.advanceTimersByTime(550)
  })
  expect(menu()).toBeTruthy()

  act(() => {
    backdrop()!.dispatchEvent(touchEvent('touchstart', backdrop()!, 1))
    backdrop()!.dispatchEvent(touchEvent('touchend', backdrop()!, 0, false))
  })
  expect(menu()).toBeNull()

  // A trailing synthetic click on another row is swallowed.
  act(() => {
    row('b').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  expect(onRowClick).not.toHaveBeenCalled()
  expect(onDrawerClose).not.toHaveBeenCalled()

  // A later tap on Note B works normally.
  act(() => {
    row('b').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    row('b').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  expect(onRowClick).toHaveBeenCalledWith('b')
})

it('absorbs the trailing click after a mouse press on the backdrop without blocking later clicks', () => {
  vi.useFakeTimers()
  const onRowClick = vi.fn()
  const onDrawerClose = vi.fn()
  render(<Harness onRowClick={onRowClick} onDrawerClose={onDrawerClose} />)

  act(() => {
    row('a').dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true }))
  })
  expect(menu()).toBeTruthy()
  const cover = backdrop()!

  // Clicking the backdrop closes the menu and swallows the trailing click even if it lands on a row.
  act(() => {
    cover.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
  })
  expect(menu()).toBeNull()

  act(() => {
    row('b').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
    row('b').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  expect(onRowClick).not.toHaveBeenCalled()
  expect(onDrawerClose).not.toHaveBeenCalled()

  // A subsequent click on Note B works normally.
  act(() => {
    row('b').dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }),
    )
    row('b').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
    row('b').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  expect(onRowClick).toHaveBeenCalledWith('b')
})

it('clears the click guard after pointerup even when no click follows', () => {
  vi.useFakeTimers()
  const onRowClick = vi.fn()
  render(<Harness onRowClick={onRowClick} onDrawerClose={vi.fn()} />)

  act(() => {
    row('a').dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true }))
  })
  const cover = backdrop()!

  // Press on backdrop, drag away, release without producing a click.
  act(() => {
    cover.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
    vi.runAllTimers()
  })

  // The next click on Note B must not be swallowed.
  act(() => {
    row('b').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  expect(onRowClick).toHaveBeenCalledWith('b')
})
