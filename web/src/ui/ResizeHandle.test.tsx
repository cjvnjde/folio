// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { ResizeHandle } from './ResizeHandle'
import { render } from './testing'

// jsdom has no pointer capture.
beforeEach(() => {
  const held = new Set<number>()
  Element.prototype.setPointerCapture = (id) => void held.add(id)
  Element.prototype.hasPointerCapture = (id) => held.has(id)
  return () => {
    Reflect.deleteProperty(Element.prototype, 'setPointerCapture')
    Reflect.deleteProperty(Element.prototype, 'hasPointerCapture')
  }
})

function handle(props: Partial<ComponentProps<typeof ResizeHandle>> = {}) {
  const drag = vi.fn()
  const save = vi.fn()
  const { host } = render(
    <ResizeHandle
      label="chat"
      edge="top"
      size={300}
      min={100}
      max={500}
      measure={() => ({ size: 200, room: 400 })}
      {...{ drag, save }}
      {...props}
    />,
  )
  const element = host.querySelector('[role=separator]')!
  const send = (event: Event) => act(() => void element.dispatchEvent(event))
  const pointer = (type: string, clientX: number, clientY: number) =>
    send(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 1, clientX, clientY }))
  return {
    drag,
    save,
    element,
    pointer,
    key: (key: string) => send(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })),
    send,
  }
}

it('starts from the size that shows, and keeps the one where it is let go', () => {
  const { pointer, drag, save } = handle()
  pointer('pointerdown', 50, 80)
  pointer('pointermove', 90, 60)
  expect(drag).toHaveBeenLastCalledWith(220)
  pointer('pointermove', 90, 130)
  expect(drag).toHaveBeenLastCalledWith(150)
  expect(save).not.toHaveBeenCalled()
  pointer('pointerup', 90, 130)
  expect(save.mock.calls).toEqual([[150]])
  pointer('lostpointercapture', 90, 130)
  expect(drag).toHaveBeenLastCalledWith()
})

it('goes neither below its least size nor beyond the room', () => {
  const { pointer, drag } = handle()
  pointer('pointerdown', 0, 500)
  pointer('pointermove', 0, 900)
  expect(drag).toHaveBeenLastCalledWith(100)
  pointer('pointermove', 0, 0)
  expect(drag).toHaveBeenLastCalledWith(400)
})

it('keeps nothing after a press alone', () => {
  const { pointer, drag, save } = handle()
  pointer('pointerdown', 5, 5)
  pointer('pointermove', 9, 5)
  pointer('pointerup', 9, 5)
  expect(drag).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it.each([
  ['top', 'ArrowUp', 'ArrowDown'],
  ['left', 'ArrowLeft', 'ArrowRight'],
  ['right', 'ArrowRight', 'ArrowLeft'],
] as const)('moves its %s edge with the arrow keys', (edge, larger, smaller) => {
  const { key, save } = handle({ edge })
  key(larger)
  expect(save).toHaveBeenLastCalledWith(212)
  key(smaller)
  expect(save).toHaveBeenLastCalledWith(188)
  key(edge === 'top' ? 'ArrowLeft' : 'ArrowUp')
  expect(save).toHaveBeenCalledTimes(2)
})

it('goes back to the default with a double-click or Enter', () => {
  const { key, send, save } = handle()
  send(new MouseEvent('dblclick', { bubbles: true }))
  key('Enter')
  expect(save.mock.calls).toEqual([[], []])
})
