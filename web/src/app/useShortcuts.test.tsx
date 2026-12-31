// @vitest-environment jsdom
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { setShortcuts } from '../ui/commands'
import { renderHook } from '../ui/testing'
import { useShortcuts } from './useShortcuts'

const computer = vi.hoisted(() => ({ onMac: false }))
vi.mock('../ui/shortcuts', async (original) => ({
  ...(await original<typeof import('../ui/shortcuts')>()),
  get onMac() {
    return computer.onMac
  },
}))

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

it('knows the key for a comment by its number, because Option changes its letter on a Mac', () => {
  const run = actions()
  const { unmount } = renderHook(useShortcuts, run)
  expect(press('µ', { metaKey: true, altKey: true, code: 'KeyM', keyCode: 77 })).toBe(false)
  expect(run.comment).toHaveBeenCalledTimes(1)
  // AltGr types that letter on other keyboards, and Windows reports it as Ctrl with Alt.
  const altGr = { ctrlKey: true, altKey: true, code: 'KeyM', keyCode: 77, modifierAltGraph: true }
  expect(press('µ', altGr)).toBe(true)
  expect(run.comment).toHaveBeenCalledTimes(1)
  unmount()
})

it('finds the keys by their place on a keyboard with another alphabet', () => {
  const run = actions()
  const { unmount } = renderHook(useShortcuts, run)
  // Russian, and Greek with Caps Lock.
  expect(press('л', { ctrlKey: true, code: 'KeyK' })).toBe(false)
  expect(press('Κ', { ctrlKey: true, code: 'KeyK' })).toBe(false)
  expect(run.search).toHaveBeenCalledTimes(2)
  expect(press('Щ', { ctrlKey: true, shiftKey: true, code: 'KeyO' })).toBe(false)
  expect(run.create).toHaveBeenCalledTimes(1)
  expect(press('ю', { ctrlKey: true, code: 'Period' })).toBe(false)
  expect(run.sidebar).toHaveBeenCalledTimes(1)
  // Dvorak has the same letters in other places, and there the letter counts.
  expect(press('t', { ctrlKey: true, code: 'KeyK' })).toBe(true)
  expect(press('k', { ctrlKey: true, code: 'KeyV' })).toBe(false)
  expect(run.search).toHaveBeenCalledTimes(3)
  unmount()
})

it('runs a command with the keys that the owner chose, and no longer with the old ones', () => {
  setShortcuts({ chat: ['Mod-Shift-7'], search: ['F4'] })
  onTestFinished(() => setShortcuts({}))
  const run = actions()
  const { unmount } = renderHook(useShortcuts, run)
  // A German keyboard types "/" with these keys.
  expect(press('/', { ctrlKey: true, shiftKey: true, keyCode: 55 })).toBe(false)
  expect(run.chat).toHaveBeenCalledTimes(1)
  expect(press('F4', {})).toBe(false)
  expect(run.search).toHaveBeenCalledTimes(1)
  for (const key of ['j', 'k', 'o']) expect(press(key)).toBe(true)
  unmount()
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

it('works in the note and in every field, but not in a dialog', () => {
  const run = actions()
  const { unmount } = renderHook(useShortcuts, run)
  document.body.innerHTML = `<input>
    <div class="ai-composer"><div contenteditable="true"></div></div>
    <div class="folio-editor"><div class="cm-content" contenteditable="true"></div></div>`
  const [title, chat, note] = document.querySelectorAll('input, [contenteditable]')
  for (const field of [title, chat, note]) expect(press('k', undefined, field)).toBe(false)
  expect(run.search).toHaveBeenCalledTimes(3)
  document.body.insertAdjacentHTML('beforeend', '<dialog open></dialog>')
  expect(press('k')).toBe(true)
  press('Escape', {})
  expect(run.escape).not.toHaveBeenCalled()
  unmount()
})

it('leaves Ctrl to the fields of a Mac, where it moves the caret', () => {
  computer.onMac = true
  onTestFinished(() => void (computer.onMac = false))
  const { unmount } = renderHook(useShortcuts, actions())
  document.body.innerHTML = '<input>'
  const field = document.querySelector('input')!
  expect(press('e', { ctrlKey: true }, field)).toBe(true)
  expect(press('e', { metaKey: true }, field)).toBe(false)
  expect(press('e', { ctrlKey: true })).toBe(false)
  unmount()
})

it('leaves the page alone while something covers it', () => {
  const run = { ...actions(), covered: () => true }
  const { unmount } = renderHook(useShortcuts, run)
  for (const key of ['f', 's', 'e']) expect(press(key)).toBe(true)
  for (const key of ['k', '.']) expect(press(key)).toBe(false)
  expect(press('O', { ctrlKey: true, shiftKey: true })).toBe(false)
  expect(run.search).toHaveBeenCalledTimes(1)
  expect(run.create).toHaveBeenCalledTimes(1)
  expect(run.sidebar).toHaveBeenCalledTimes(1)
  press('Escape', {})
  expect(run.escape).toHaveBeenCalledTimes(1)
  document.body.innerHTML = '<div role="menu"><button></button></div>'
  press('Escape', {}, document.querySelector('button')!)
  expect(run.escape).toHaveBeenCalledTimes(1)
  unmount()
})
