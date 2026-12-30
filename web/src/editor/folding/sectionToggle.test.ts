// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { openNote } from '../testing/testNote'
import { collapsed } from './folds'

function touchEvent(type: string, x: number, y: number, id = 1) {
  const touch = { identifier: id, clientX: x, clientY: y }
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [touch] })
  Object.defineProperty(event, 'changedTouches', { value: [touch] })
  return event
}

it('toggles a heading on touch without focusing the editor, and ignores swipes', async () => {
  const { view } = await openNote('# One\n\nHidden body.\n\n# Two\n\nMore.')
  view.contentDOM.blur()
  expect(document.activeElement).not.toBe(view.contentDOM)

  const arrow = view.dom.querySelector<HTMLElement>('.folio-fold')!
  expect(collapsed(view.state)).toHaveLength(0)

  // A touch tap prevents the default editable focus and collapses the heading once.
  arrow.dispatchEvent(touchEvent('touchstart', 20, 20))
  const end = touchEvent('touchend', 21, 21)
  arrow.dispatchEvent(end)
  expect(end.defaultPrevented).toBe(true)
  expect(collapsed(view.state)).toHaveLength(1)
  expect(document.activeElement).not.toBe(view.contentDOM)

  // A follow-up synthetic click right after the tap does not toggle a second time.
  arrow.click()
  expect(collapsed(view.state)).toHaveLength(1)

  // Moving the finger beyond tap distance leaves scrolling alone and does not toggle.
  arrow.dispatchEvent(touchEvent('touchstart', 20, 20))
  arrow.dispatchEvent(touchEvent('touchmove', 20, 48))
  const swipeEnd = touchEvent('touchend', 20, 48)
  arrow.dispatchEvent(swipeEnd)
  expect(swipeEnd.defaultPrevented).toBe(false)
  expect(collapsed(view.state)).toHaveLength(1)
})
