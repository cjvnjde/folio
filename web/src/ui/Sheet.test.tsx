// @vitest-environment jsdom
import { act, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { beforeEach, expect, it, vi } from 'vitest'
import { pullsSheet, Sheet, useSheetDrag } from './Sheet'
import { render } from './testing'

const close = vi.fn()

/** The panel comes from elsewhere in the app, as chat and comments do. */
function Workspace() {
  const drag = useSheetDrag()
  const container = useRef<HTMLDivElement>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)
  return (
    <div ref={container} {...drag.workspace}>
      <main>
        {host &&
          createPortal(
            <>
              <div className="review-header">
                <h2>Comments</h2>
                <button>Search</button>
              </div>
              <p>Text</p>
            </>,
            host,
          )}
      </main>
      <Sheet
        open
        label="Comments"
        className=""
        host={setHost}
        container={container}
        drag={drag.sheet}
        close={close}
        onClosed={() => {}}
      />
    </div>
  )
}

const find = (selector: string) => document.querySelector<HTMLElement>(selector)!

beforeEach(async () => {
  close.mockClear()
  // jsdom has no layout. The screen and the sheet are 800 pixels high.
  for (const size of ['offsetHeight', 'clientHeight'] as const)
    vi.spyOn(HTMLElement.prototype, size, 'get').mockReturnValue(800)
  render(<Workspace />)
  // The sheet comes in over the next frames.
  await act(() => new Promise((shown) => setTimeout(shown, 50)))
})

async function press(target: Element, type: string, clientY: number, pointerType = 'mouse') {
  document.elementFromPoint = () => target
  const buttons = type === 'pointerup' ? 0 : 1
  const event = { bubbles: true, cancelable: true, clientY, buttons, pointerType, pointerId: 1 }
  await act(async () => void target.dispatchEvent(new PointerEvent(type, event)))
}
async function pull(target: Element, places: number[], pointerType?: string) {
  await press(target, 'pointerdown', places[0], pointerType)
  for (const place of places) await press(target, 'pointermove', place, pointerType)
}

it('goes away when a mouse pulls its top down', async () => {
  await pull(find('h2'), [270, 400, 700])
  expect(find('.sheet').hasAttribute('data-swiping')).toBe(true)
  expect(find('.sheet').style.getPropertyValue('--drawer-swipe-movement-y')).toBe('430px')
  expect(close).not.toHaveBeenCalled()
  await press(find('h2'), 'pointerup', 700)
  expect(close).toHaveBeenCalledOnce()
})

/** A click of the mouse ends on the sheet, which has followed the mouse since the press. */
async function click(target: Element, from: number, to = from) {
  await pull(target, [from, to])
  await press(target, 'pointerup', to)
  await act(async () => {
    find('.sheet').dispatchEvent(new MouseEvent('click', { bubbles: true, clientY: to, detail: 1 }))
  })
}
const bar = () => find('.sheet-grip button').getAttribute('aria-label')

it('changes its size with a click on its bar and with the keys', async () => {
  expect(bar()).toBe('Expand comments')
  await click(find('.sheet-grip'), 264)
  expect(bar()).toBe('Shrink comments')
  await click(find('.sheet-grip'), 8)
  expect(bar()).toBe('Expand comments')
  act(() => find('.sheet-grip button').click())
  expect(bar()).toBe('Shrink comments')
  expect(close).not.toHaveBeenCalled()
})

it('is pulled by its bar, which then does not change the size as well', async () => {
  await click(find('.sheet-grip'), 264, 700)
  expect(close).toHaveBeenCalledOnce()
  expect(bar()).toBe('Expand comments')
})

it('keeps its size with a click beside the bar', async () => {
  await click(find('h2'), 270)
  expect(bar()).toBe('Expand comments')
})

it('stays where it is when a mouse selects text or presses a button', async () => {
  for (const selector of ['p', '.review-header button']) {
    await pull(find(selector), [270, 400, 700])
    expect(find('.sheet').hasAttribute('data-swiping')).toBe(false)
    await press(find(selector), 'pointerup', 700)
  }
  expect(close).not.toHaveBeenCalled()
})

it('closes with a click on the dimmed page, not with the one that ends a pull', () => {
  act(() => find('.sheet').click())
  expect(close).not.toHaveBeenCalled()
  act(() => find('.sheet-dim').click())
  expect(close).toHaveBeenCalledOnce()
})

it('leaves the focus alone while a mouse pulls, but not after a tap', async () => {
  const mousedown = () => {
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => void find('h2').dispatchEvent(event))
    return event.defaultPrevented
  }
  await press(find('h2'), 'pointerdown', 270, 'touch')
  expect(mousedown()).toBe(false)
  await press(find('h2'), 'pointerdown', 270)
  expect(mousedown()).toBe(true)
})

it('is not pulled by the same top beside the page', () => {
  const header = document.createElement('div')
  header.className = 'review-header'
  expect(pullsSheet({ target: header, pointerType: 'mouse' })).toBe(false)
  expect(pullsSheet({ target: find('h2'), pointerType: 'mouse' })).toBe(true)
})
