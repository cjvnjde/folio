// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { renderHook } from '../ui/testing'
import { useShortcuts } from './useShortcuts'

const action = () => vi.fn<() => void>()
const actions = () => ({
  escape: action(),
  covered: () => false,
  search: action(),
  create: action(),
  rename: action(),
  find: action(),
  save: action(),
  source: action(),
  sidebar: action(),
  chat: action(),
  comment: action(),
})
type Actions = Parameters<typeof useShortcuts>[0]

// Tells whether the browser may still act on the key.
function press(key: string, options: KeyboardEventInit = { ctrlKey: true }, target: Element = document.body) {
  return target.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }),
  )
}
afterEach(() => (document.body.innerHTML = ''))

it('runs the action of a shortcut and keeps the key from the browser', () => {
  const run = actions()
  const { unmount } = renderHook(useShortcuts, run)
  for (const key of ['k', 'O']) expect(press(key)).toBe(false)
  expect(press('F', { metaKey: true, shiftKey: true })).toBe(false)
  expect(run.search).toHaveBeenCalledTimes(3)
  expect(press('O', { metaKey: true, shiftKey: true })).toBe(false)
  expect(run.create).toHaveBeenCalledTimes(1)
  expect(run.search).toHaveBeenCalledTimes(3)
  expect(press('f')).toBe(false)
  expect(run.find).toHaveBeenCalledTimes(1)
  expect(press('m')).toBe(true)
  expect(press('m', { ctrlKey: true, altKey: true })).toBe(false)
  expect(run.comment).toHaveBeenCalledTimes(1)
  expect(press('.')).toBe(false)
  expect(run.sidebar).toHaveBeenCalledTimes(1)
  expect(press('k', {})).toBe(true)
  expect(press('F2', {})).toBe(false)
  expect(run.rename).toHaveBeenCalledTimes(1)
  unmount()
  expect(press('k')).toBe(true)
})

it('leaves a key to the browser while its action is not available', () => {
  const unavailable: Actions = { ...actions(), find: false, comment: null }
  const { rerender, unmount } = renderHook(useShortcuts, unavailable)
  expect(press('f')).toBe(true)
  const find = action()
  rerender({ ...actions(), find })
  expect(press('f')).toBe(false)
  expect(find).toHaveBeenCalledTimes(1)
  unmount()
})

it('stays out of fields and dialogs, but not of the note', () => {
  const run = actions()
  const { unmount } = renderHook(useShortcuts, run)
  document.body.innerHTML = `<input>
    <div class="ai-composer"><button></button></div>
    <div class="folio-editor"><div class="cm-content" contenteditable="true"></div></div>`
  const find = (selector: string) => document.querySelector(selector)!
  expect(press('k', undefined, find('input'))).toBe(true)
  expect(press('k', undefined, find('.ai-composer button'))).toBe(true)
  expect(press('k', undefined, find('.cm-content'))).toBe(false)
  document.body.insertAdjacentHTML('beforeend', '<dialog open></dialog>')
  expect(press('k')).toBe(true)
  press('Escape', {})
  expect(run.escape).not.toHaveBeenCalled()
  unmount()
})

it('only closes things with Escape while something covers the page', () => {
  const run = { ...actions(), covered: () => true }
  const { unmount } = renderHook(useShortcuts, run)
  expect(press('k')).toBe(true)
  press('Escape', {})
  expect(run.escape).toHaveBeenCalledTimes(1)
  document.body.innerHTML = '<div role="menu"><button></button></div>'
  press('Escape', {}, document.querySelector('button')!)
  expect(run.escape).toHaveBeenCalledTimes(1)
  unmount()
})
