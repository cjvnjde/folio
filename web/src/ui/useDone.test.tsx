// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { render } from './testing'
import { useDone } from './useDone'

function Button() {
  const [done, show] = useDone()
  return <button onClick={show}>{done ? 'Copied' : 'Copy'}</button>
}

it('shows for a moment after the last click that it did its work', () => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  const button = render(<Button />).host.querySelector('button')!
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms))
  act(() => button.click())
  wait(1000)
  act(() => button.click())
  wait(1000)
  expect(button.textContent).toBe('Copied')
  wait(500)
  expect(button.textContent).toBe('Copy')
})
