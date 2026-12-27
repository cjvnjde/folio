import { afterEach, expect, it } from 'vitest'
import { assign, commands, commandsFor, holders, isChanged, keysOf, setShortcuts } from './commands'
import type { KeyPress } from './shortcuts'

const press = (key: string, held: Partial<KeyPress> = {}) =>
  ({ key, code: '', keyCode: 0, getModifierState: () => false, ...held }) as KeyPress
afterEach(() => setShortcuts({}))

it('has no keys twice, except for those that search as long as no text is selected', () => {
  const all = Object.values(commands).flatMap(({ keys }) => keys)
  expect(all.filter((combo, at) => all.indexOf(combo) !== at)).toEqual(['Mod-k'])
  expect(holders('search', ['Mod-k'], {})).toEqual([])
  expect(holders('chat', ['Mod-k'], {})).toEqual(['search', 'link'])
})

it('stores only what is not the default', () => {
  const changed = assign('chat', ['Mod-Shift-c'], {})
  expect(changed).toEqual({ chat: ['Mod-Shift-c'] })
  expect(isChanged('chat', changed)).toBe(true)
  expect(assign('chat', ['Mod-j'], changed)).toEqual({})
})

it('takes keys from the command that had them, which gets them back with the default', () => {
  const taken = assign('chat', ['Mod-o'], {})
  expect(keysOf('chat', taken)).toEqual(['Mod-o'])
  expect(keysOf('search', taken)).toEqual(['Mod-k', 'Mod-Shift-f'])
  expect(isChanged('search', taken)).toBe(true)
  const back = assign('chat', ['Mod-j'], taken)
  expect(keysOf('search', back)).toEqual(['Mod-k', 'Mod-o', 'Mod-Shift-f'])
  // Going back can take keys as well.
  const swapped = assign('sidebar', ['Mod-j'], taken)
  expect(holders('chat', ['Mod-j'], swapped)).toEqual(['sidebar'])
  const again = assign('chat', ['Mod-j'], swapped)
  expect(keysOf('chat', again)).toEqual(['Mod-j'])
  expect(keysOf('sidebar', again)).toEqual([])
})

it('takes keys that were chosen for another command', () => {
  const chosen = assign('rename', ['Mod-Shift-r', 'F2'], {})
  expect(assign('source', ['Mod-Shift-r'], chosen)).toEqual({ rename: ['F2'], source: ['Mod-Shift-r'] })
})

it('takes the other name of the same keys too, because it would be found first', () => {
  // "&" is on the key with the 7.
  const odd = assign('chat', ['Mod-Shift-&'], {})
  const next = assign('sidebar', ['Mod-Shift-7'], odd, ['Mod-Shift-&'])
  expect([keysOf('chat', next), keysOf('number', next)]).toEqual([[], []])
  setShortcuts(next)
  expect(commandsFor(press('&', { ctrlKey: true, shiftKey: true, keyCode: 55 }), false)).toEqual(['sidebar'])
})

it('finds the commands for pressed keys', () => {
  expect(commandsFor(press('k', { metaKey: true }), true)).toEqual(['search', 'link'])
  expect(commandsFor(press('k', { ctrlKey: true }), true)).toEqual([])
  expect(commandsFor(press('k'), false)).toEqual([])
  setShortcuts({ chat: ['Ctrl-k'], search: [] })
  expect(commandsFor(press('k', { ctrlKey: true }), true)).toEqual(['chat'])
  expect(commandsFor(press('k', { metaKey: true }), true)).toEqual(['link'])
})
