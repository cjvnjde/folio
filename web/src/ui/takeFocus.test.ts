// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { takeFocus } from './takeFocus'

it('shows the focus only to who uses the keyboard', () => {
  const button = document.createElement('button')
  const focus = vi.spyOn(button, 'focus')
  const visible = (event: string) => {
    document.dispatchEvent(new Event(event))
    takeFocus(button)
    return focus.mock.lastCall![0]!.focusVisible
  }
  expect(visible('pointerdown')).toBe(false)
  expect(visible('keydown')).toBe(true)
  expect(visible('pointerdown')).toBe(false)
})
