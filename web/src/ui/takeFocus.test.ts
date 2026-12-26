// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { leaveText, returnFocus, takeFocus } from './takeFocus'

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

it('takes the caret out of the text that had the focus', () => {
  const text = document.createElement('div'),
    tools = document.createElement('div')
  text.textContent = 'Text'
  text.tabIndex = tools.tabIndex = -1
  document.body.replaceChildren(text, tools)
  text.focus()
  getSelection()!.collapse(text.firstChild, 2)
  leaveText(null)
  expect(getSelection()!.focusOffset).toBe(2)
  leaveText(tools)
  expect(document.activeElement).toBe(tools)
  expect(getSelection()!.rangeCount).toBe(0)
})

it('gives the focus back from a button that was held, not from one that a key went to', () => {
  const text = document.createElement('input'),
    tool = document.createElement('button')
  document.body.replaceChildren(text, tool)
  tool.addEventListener('focus', returnFocus)
  document.dispatchEvent(new Event('pointerdown'))
  text.focus()
  tool.focus()
  expect(document.activeElement).toBe(text)
  document.dispatchEvent(new Event('keydown'))
  tool.focus()
  expect(document.activeElement).toBe(tool)
})
