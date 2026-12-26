import { describe, expect, it } from 'vitest'
import { keys, shortcutLetter } from './shortcuts'

describe('shortcut labels', () => {
  it('follow the conventions of each system', () => {
    expect(
      ['Mod-k', 'Mod-Shift-z', 'Mod-Alt-m', 'Mod-Enter', 'Mod-click', 'Mod-`'].map((s) => keys(s, true)),
    ).toEqual(['⌘K', '⇧⌘Z', '⌥⌘M', '⌘Enter', '⌘-click', '⌘`'])
    expect(
      ['Mod-k', 'Mod-Shift-z', 'Mod-Alt-m', 'Mod-Enter', 'Mod-click'].map((s) => keys(s, false)),
    ).toEqual(['Ctrl+K', 'Ctrl+Shift+Z', 'Ctrl+Alt+M', 'Ctrl+Enter', 'Ctrl+click'])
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
