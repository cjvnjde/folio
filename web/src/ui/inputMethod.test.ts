// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { forInputMethod } from './inputMethod'

const press = (key: string, init: KeyboardEventInit = {}, type = 'keydown') =>
  new KeyboardEvent(type, { key, ...init })

it('knows the keys that an input method takes', () => {
  expect(forInputMethod(press('Enter'))).toBe(false)
  expect(forInputMethod(press('Enter', { isComposing: true }))).toBe(true)
  // Safari ends the composition first.
  expect(forInputMethod(press('Enter', { keyCode: 229 }))).toBe(true)
  expect(forInputMethod({ nativeEvent: press('Enter', { keyCode: 229 }) })).toBe(true)
})

it('leaves typed text alone, such as an å', () => {
  expect(forInputMethod(press('å', { keyCode: 229 }, 'keypress'))).toBe(false)
  expect(forInputMethod(new InputEvent('beforeinput', { data: 'å' }))).toBe(false)
  expect(forInputMethod(new InputEvent('beforeinput', { data: 'に', isComposing: true }))).toBe(true)
})
