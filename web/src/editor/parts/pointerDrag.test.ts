// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { pointerDrag } from './pointerDrag'

function start() {
  const element = document.createElement('div')
  element.setPointerCapture = vi.fn()
  const send = (type: string, x: number, pointerId = 1) =>
    element.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: 5, pointerId }))
  const move = vi.fn(),
    end = vi.fn()
  pointerDrag(element, new PointerEvent('pointerdown', { clientX: 10, clientY: 5, pointerId: 1 }), {
    move,
    end,
  })
  return { send, move, end }
}

it('follows one pointer until it is released', () => {
  const { send, move, end } = start()
  send('pointermove', 30, 2)
  send('pointermove', 25)
  expect(move.mock.calls.map(([dx, dy]) => [dx, dy])).toEqual([[15, 0]])
  send('pointerup', 25)
  send('lostpointercapture', 25)
  send('pointermove', 90)
  expect(end.mock.calls).toEqual([[true]])
  expect(move).toHaveBeenCalledOnce()
})

it('tells when the drag was interrupted', () => {
  const { send, end } = start()
  send('pointercancel', 25)
  expect(end.mock.calls).toEqual([[false]])
})
