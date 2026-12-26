// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from './testing'
import { useHold } from './useHold'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function box() {
  const held = vi.fn()
  const click = vi.fn()
  function Box() {
    return (
      <div {...useHold(held)}>
        <button onClick={click} />
      </div>
    )
  }
  const button = render(<Box />).host.querySelector('button')!
  const send = (type: string, init: PointerEventInit = {}) =>
    act(() => void button.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, ...init })))
  return { held, click, send, wait: (time: number) => act(() => void vi.advanceTimersByTime(time)) }
}

it('tells what is held, and letting go is no click', () => {
  const { held, click, send, wait } = box()
  send('pointerdown')
  wait(600)
  expect(held).toHaveBeenCalledOnce()
  send('pointerup')
  send('click')
  expect(click).not.toHaveBeenCalled()
  send('pointerdown')
  send('pointerup')
  send('click')
  expect(click).toHaveBeenCalledOnce()
})

it('holds with a finger that an iPhone takes for the second one', () => {
  const { held, send, wait } = box()
  send('pointerdown', { isPrimary: false })
  wait(600)
  expect(held).toHaveBeenCalledOnce()
})

it('holds nothing with two fingers, with one that moves, or after a tap that never ended', () => {
  const { held, send, wait } = box()
  send('pointerdown')
  send('pointerdown', { isPrimary: false })
  wait(600)
  send('pointerup')
  send('pointerdown')
  send('pointermove', { clientY: 30 })
  wait(600)
  send('pointerup')
  send('pointerdown')
  send('click')
  wait(600)
  expect(held).not.toHaveBeenCalled()
})
