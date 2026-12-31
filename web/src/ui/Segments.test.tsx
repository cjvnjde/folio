// @vitest-environment jsdom
import { act, useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { Segments } from './Segments'
import { render } from './testing'

const animate = vi.fn((_frames: Keyframe[], _options: KeyframeAnimationOptions) => ({}) as Animation)
let still = false
beforeEach(() => {
  still = false
  animate.mockClear()
  Element.prototype.animate = animate
  vi.stubGlobal('matchMedia', () => ({ matches: still }))
})

/** A switch whose choices are each 50 pixels wide, side by side. */
function open(start?: 'a' | 'b' | 'c') {
  const again = vi.fn()
  const Switch = () => {
    const [value, choose] = useState(start)
    return (
      <Segments
        label="Way"
        value={value}
        options={[
          ['a', 'First'],
          ['b', 'Second'],
          ['c', <i key="c" />, { title: 'Third', 'aria-label': 'Third' }],
        ]}
        onChange={choose}
        onAgain={again}
      />
    )
  }
  const { host } = render(<Switch />)
  const buttons = [...host.querySelectorAll('button')]
  buttons.forEach((button, at) => (button.getBoundingClientRect = () => new DOMRect(at * 50, 0, 50, 28)))
  return {
    again,
    buttons,
    press: (at: number) => act(async () => buttons[at].click()),
    on: () =>
      buttons.filter((one) => one.ariaPressed === 'true').map((one) => one.ariaLabel ?? one.textContent),
  }
}

it('always has one choice on, and says when that one is pressed again', async () => {
  const { again, press, on } = open('a')
  await press(2)
  expect(on()).toEqual(['Third'])
  expect(again).not.toHaveBeenCalled()
  await press(2)
  expect(on()).toEqual(['Third'])
  expect(again).toHaveBeenCalledOnce()
})

it('goes from one choice to the next with the arrow keys', async () => {
  const { buttons } = open('a')
  const arrow = (key: string) =>
    act(async () =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      ),
    )
  await act(async () => buttons[0].focus())
  await arrow('ArrowRight')
  expect(document.activeElement).toBe(buttons[1])
  await arrow('ArrowLeft')
  expect(document.activeElement).toBe(buttons[0])
})

it('moves its mark from the choice before to the new one', async () => {
  const { buttons, press } = open('a')
  expect(animate).not.toHaveBeenCalled()
  await press(2)
  expect(animate.mock.contexts).toEqual([buttons[2]])
  const [frames, options] = animate.mock.lastCall!
  expect(frames[0]).toEqual({ translate: '-100px 0px', width: '50px' })
  expect(options.pseudoElement).toBe('::before')
  still = true
  await press(0)
  expect(animate).toHaveBeenCalledOnce()
})

it('can have nothing on yet', async () => {
  const { press, on } = open()
  expect(on()).toEqual([])
  await press(1)
  expect(on()).toEqual(['Second'])
  expect(animate).not.toHaveBeenCalled()
})
