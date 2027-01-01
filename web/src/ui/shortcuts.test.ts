import { describe, expect, it } from 'vitest'
import { keys, pressed, shortcutLetter, typesText, type KeyPress } from './shortcuts'

describe('shortcut labels', () => {
  it('follow the conventions of each system', () => {
    expect(
      ['Mod-k', 'Mod-Shift-z', 'Mod-Alt-m', 'Mod-Enter', 'Mod-click', 'Mod-`'].map((s) => keys(s, true)),
    ).toEqual(['⌘K', '⇧⌘Z', '⌥⌘M', '⌘Enter', '⌘-click', '⌘`'])
    expect(
      ['Mod-k', 'Mod-Shift-z', 'Mod-Alt-m', 'Mod-Enter', 'Mod-click'].map((s) => keys(s, false)),
    ).toEqual(['Ctrl+K', 'Ctrl+Shift+Z', 'Ctrl+Alt+M', 'Ctrl+Enter', 'Ctrl+click'])
  })

  it('show arrows, and Control of a Mac', () => {
    expect(['Alt-ArrowUp', 'Mod-Ctrl-Alt-Shift-k', 'Mod--'].map((s) => keys(s, true))).toEqual([
      '⌥↑',
      '⌃⌥⇧⌘K',
      '⌘-',
    ])
    expect(keys('Alt-ArrowDown', false)).toBe('Alt+↓')
  })
})

describe('the letter of a shortcut', () => {
  it('is the one that is typed, or on a keyboard with another alphabet the one at its place', () => {
    expect(shortcutLetter({ key: 'S', code: 'KeyS' })).toBe('s')
    expect(shortcutLetter({ key: 'a', code: 'KeyQ' })).toBe('a')
    expect(shortcutLetter({ key: 'ф', code: 'KeyA' })).toBe('a')
    expect(shortcutLetter({ key: 'ю', code: 'Period' })).toBe('.')
    expect(shortcutLetter({ key: 'ö', code: 'Semicolon' })).toBe('ö')
    expect(shortcutLetter({ key: 'Enter', code: 'Enter' })).toBe('enter')
    // AltGr types this letter on a Ukrainian keyboard.
    expect(shortcutLetter({ key: 'ґ', code: 'KeyU', altKey: true })).toBe('ґ')
  })
})

describe('the names of pressed keys', () => {
  const press = (key: string, keyCode: number, held = '', more: Partial<KeyPress> = {}) =>
    ({
      key,
      keyCode,
      code: '',
      ctrlKey: held.includes('Ctrl'),
      metaKey: held.includes('Meta'),
      altKey: held.includes('Alt'),
      shiftKey: held.includes('Shift'),
      getModifierState: (name) => held.includes(name),
      ...more,
    }) as KeyPress

  it('start with what is typed, and go on with the key itself', () => {
    expect(pressed(press('Z', 90, 'Ctrl Shift'), false)).toEqual(['Mod-Shift-z'])
    expect(pressed(press('&', 55, 'Ctrl Shift'), false)).toEqual(['Mod-Shift-&', 'Mod-Shift-7', 'Mod-&'])
    // A German keyboard has "/" on that key, and a French one the dot on the one with ";".
    expect(pressed(press('/', 55, 'Ctrl Shift'), false)).toContain('Mod-Shift-7')
    expect(pressed(press('.', 59, 'Ctrl Shift'), false)).toContain('Mod-.')
    expect(pressed(press('F3', 114, 'Shift'), false)).toEqual(['Shift-F3'])
    expect(pressed(press(' ', 32, 'Ctrl'), false)).toEqual(['Mod-Space'])
  })

  it('tell Ctrl from ⌘ only on a Mac', () => {
    expect(pressed(press('k', 75, 'Meta Ctrl'), true)).toEqual(['Mod-Ctrl-k'])
    expect(pressed(press('k', 75, 'Ctrl'), true)).toEqual(['Ctrl-k'])
    expect(pressed(press('k', 75, 'Meta'), false)).toEqual(['Mod-k'])
  })

  it('know the letter under what Option types, but leave AltGr alone', () => {
    expect(pressed(press('µ', 77, 'Meta Alt'), true)).toEqual(['Mod-Alt-µ', 'Mod-Alt-m'])
    // Option with N waits for a letter to put a tilde on.
    expect(pressed(press('Dead', 78, 'Meta Alt'), true)).toEqual(['Mod-Alt-n'])
    expect(pressed(press('µ', 77, 'Alt'), true)).toEqual(['Alt-µ'])
    expect(pressed(press('µ', 77, 'Ctrl Alt AltGraph'), false)).toEqual(['Mod-Alt-µ'])
  })

  it('tell a character from a shortcut, also one that needs Option or AltGr', () => {
    const types = (mac: boolean, ...of: Parameters<typeof press>) => typesText(press(...of), mac)
    expect([types(true, 'a', 65), types(false, 'A', 65, 'Shift')]).toEqual([true, true])
    expect([types(true, '@', 76, 'Alt'), types(false, '@', 81, 'Ctrl Alt AltGraph')]).toEqual([true, true])
    expect([types(true, 'µ', 77, 'Meta Alt'), types(false, 'm', 77, 'Alt')]).toEqual([false, false])
    expect([types(false, 'k', 75, 'Ctrl'), types(false, 'Enter', 13)]).toEqual([false, false])
  })

  it('go by the place of the key on a keyboard with another alphabet', () => {
    expect(pressed(press('л', 0, 'Ctrl', { code: 'KeyK' }), false)).toEqual(['Mod-k'])
    expect(pressed(press('ь', 77, 'Ctrl Alt', { code: 'KeyM' }), false)).toContain('Mod-Alt-m')
  })
})
