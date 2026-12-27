// @vitest-environment jsdom
import { expect, it } from 'vitest'
import type { Shortcuts } from '../ui/commands'
import { matches, readKeys } from './pressedKeys'

// These tests run as on Windows or Linux.
const read = (key: string, keyCode: number, held: KeyboardEventInit = {}, shortcuts: Shortcuts = {}) =>
  readKeys(new KeyboardEvent('keydown', { key, keyCode, ...held }), 'chat', shortcuts)
const ctrl = { ctrlKey: true }

it('reads keys, and by the character that stands on them', () => {
  expect(read('d', 68, ctrl)).toEqual({ combo: 'Mod-d', inTheWay: [], taken: [] })
  expect(read('F6', 117)).toEqual({ combo: 'F6', inTheWay: [], taken: [] })
  expect(read('*', 56, { ctrlKey: true, shiftKey: true })).toEqual({
    combo: 'Mod-Shift-8',
    inTheWay: ['Mod-Shift-*'],
    taken: ['bullet'],
  })
  expect(read('ArrowUp', 38, { altKey: true })).toMatchObject({ combo: 'Alt-ArrowUp', taken: ['up'] })
})

it('waits while only a modifier is pressed', () => {
  expect(read('Control', 17, ctrl)).toBeUndefined()
  expect(read('AudioVolumeUp', 175)).toBeUndefined()
})

it.each<[string, string, number, KeyboardEventInit]>([
  ['Hold Ctrl or Alt as well.', 'k', 75, {}],
  ['Hold Ctrl or Alt as well.', '?', 191, { shiftKey: true }],
  ['The browser or the system has Ctrl+T for itself.', 't', 84, ctrl],
  ['The browser or the system has Ctrl+Shift+N for itself.', 'N', 78, { ctrlKey: true, shiftKey: true }],
  ['The browser or the system has Alt+F4 for itself.', 'F4', 115, { altKey: true }],
  ['The system has the keys with ⊞ for itself.', 'k', 75, { metaKey: true }],
  ['Ctrl+C is always for “Copy”.', 'c', 67, ctrl],
  ['Ctrl+Shift+Z is always for “Redo”.', 'Z', 90, { ctrlKey: true, shiftKey: true }],
  ['Ctrl+Enter is for writing.', 'Enter', 13, ctrl],
  ['Ctrl+← is for writing.', 'ArrowLeft', 37, ctrl],
  ['↑ is for writing.', 'ArrowUp', 38, {}],
  [
    'These keys type “µ”. Hold Ctrl or Alt as well.',
    'µ',
    77,
    { ctrlKey: true, altKey: true, modifierAltGraph: true },
  ],
])('says "%s"', (problem, key, keyCode, held) => {
  expect(read(key, keyCode, held)).toEqual({ problem })
})

it('finds a command by its name or its keys', () => {
  const found = (typed: string) => matches('comment', typed, {})
  for (const typed of ['', 'com', 'Ctrl+Alt+M', 'ctrl m', 'alt']) expect(found(typed)).toBe(true)
  for (const typed of ['chat', 'Ctrl+K', 'shift']) expect(found(typed)).toBe(false)
  expect(matches('chat', 'F6', { chat: ['F6'] })).toBe(true)
  expect(matches('up', 'arrow', {})).toBe(true)
})
