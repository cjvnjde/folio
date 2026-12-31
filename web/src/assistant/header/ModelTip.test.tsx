// @vitest-environment jsdom
import { act, useRef } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { render } from '../../ui/testingDom'
import { ModelTip } from './ModelTip'

// Not in a file with tests that wait for a popover: a frame of the page that is asked for
// meanwhile never comes.
beforeEach(() => {
  vi.useFakeTimers()
  return () => vi.useRealTimers()
})

async function shown() {
  function Model() {
    const button = useRef<HTMLButtonElement>(null)
    return (
      <>
        <button ref={button}>server</button>
        <ModelTip button={button} side="bottom" text="server · 42%" hidden={false} />
      </>
    )
  }
  const { button } = await render(<Model />)
  const element = button('server')
  return {
    element,
    point: (type: string, pointerType: string, clientX = 5) =>
      act(async () => {
        element.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType, clientX }))
      }),
    wait: () => act(async () => vi.advanceTimersByTime(500)),
    tooltip: () => document.querySelector<HTMLElement>('.ai-context-tooltip[data-open]'),
  }
}

it('shows while the mouse rests on the button', async () => {
  const { point, wait, tooltip } = await shown()
  await point('pointermove', 'mouse')
  expect(tooltip()).toBeNull()
  await wait()
  expect(tooltip()!.textContent).toBe('server · 42%')
  await point('pointermove', 'mouse', 50)
  expect(tooltip()).toBeNull()
})

// The page would move under the finger, and the tap would miss the button.
it('stays away after a tap, which focuses the button too', async () => {
  const { element, point, wait, tooltip } = await shown()
  const matches = vi.spyOn(element, 'matches').mockReturnValue(false)
  await point('pointermove', 'touch')
  await point('pointerdown', 'touch')
  await act(async () => element.focus())
  await wait()
  expect(tooltip()).toBeNull()
  expect(matches).toHaveBeenCalledWith(':focus-visible')
})

it('shows when a key brings the focus to the button', async () => {
  const { element, tooltip } = await shown()
  vi.spyOn(element, 'matches').mockReturnValue(true)
  await act(async () => element.focus())
  expect(tooltip()).toBeTruthy()
  await act(async () => element.blur())
  expect(tooltip()).toBeNull()
})
