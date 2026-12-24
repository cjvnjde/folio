// @vitest-environment jsdom
import { act } from 'react'
import { Menu } from '@base-ui/react/menu'
import { beforeEach, expect, it, vi } from 'vitest'
import { Popup } from './Popup'
import { render } from './testing'

let typing = false
vi.mock('./typing', () => ({ useKeyboardOpen: () => typing }))
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)
const wait = (time: number) => new Promise<void>((done) => setTimeout(done, time))
// A menu fades out while the next one is open already.
Element.prototype.getAnimations = () => [{ finished: wait(50) } as unknown as Animation]

/** Lets a menu open or close, and the focus move. */
const settle = () => act(() => wait(100))

/** Presses like a finger does, and moves the focus as a browser would. */
async function tap(target: HTMLElement) {
  const press = { bubbles: true, cancelable: true, detail: 1 }
  const touch = { ...press, pointerType: 'touch', width: 20, height: 20, pressure: 1 }
  const send = (event: Event) => {
    act(() => void target.dispatchEvent(event))
    return !event.defaultPrevented
  }
  send(new PointerEvent('pointerdown', touch))
  send(new PointerEvent('pointerup', touch))
  // The library ignores a move without a distance.
  send(new MouseEvent('mousemove', { ...press, movementX: 1 }))
  if (send(new MouseEvent('mousedown', press))) act(() => target.focus())
  send(new MouseEvent('mouseup', press))
  send(new PointerEvent('click', touch))
  await settle()
}

function menus() {
  const refocus = vi.fn(() => field.focus())
  const choose = vi.fn()
  const { host } = render(
    <>
      <input />
      {['Model', 'Effort'].map((name) => (
        <Popup key={name} label={name} trigger={name} refocus={refocus}>
          <Menu.Item onClick={() => choose(name)}>First</Menu.Item>
        </Popup>
      ))}
    </>,
  )
  const field = host.querySelector('input')!
  const button = (name: string) => host.querySelector<HTMLElement>(`[aria-label=${name}]`)!
  const shown = () => document.querySelector<HTMLElement>('.ai-menu[data-open]')
  act(() => field.focus())
  return { field, button, shown, refocus, choose, item: () => shown()!.querySelector('div')! }
}

beforeEach(() => {
  typing = false
})

it('leaves the focus in the text while a touch keyboard is open', async () => {
  typing = true
  const { field, button, shown, choose, item } = menus()
  const left = vi.fn()
  field.addEventListener('blur', left)
  await tap(button('Model'))
  expect(shown()).toBeTruthy()
  await tap(button('Effort'))
  await tap(item())
  expect(choose.mock.calls).toEqual([['Effort']])
  expect(shown()).toBe(null)
  expect(left).not.toHaveBeenCalled()
})

it('takes the focus without a touch keyboard, and gives it back', async () => {
  const { field, button, shown, item, refocus } = menus()
  await tap(button('Model'))
  expect(shown()!.contains(document.activeElement)).toBe(true)
  await tap(item())
  expect(refocus).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(field)
})

it('leaves the focus to the next menu, or to what was pressed', async () => {
  const { field, button, shown, refocus } = menus()
  await tap(button('Model'))
  await tap(button('Effort'))
  expect(refocus).not.toHaveBeenCalled()
  expect(shown()!.contains(document.activeElement)).toBe(true)
  await tap(field)
  expect(shown()).toBe(null)
  expect(refocus).not.toHaveBeenCalled()
})
