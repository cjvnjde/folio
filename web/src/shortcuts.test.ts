import { describe, expect, it } from 'vitest'
import { keys } from './shortcuts'

describe('shortcut labels', () => {
  it('follow the conventions of each system', () => {
    expect(['Mod-k', 'Mod-Shift-z', 'Mod-Alt-m', 'Mod-Enter', 'Mod-click', 'Mod-`'].map((s) => keys(s, true))).toEqual([
      '⌘K',
      '⇧⌘Z',
      '⌥⌘M',
      '⌘Enter',
      '⌘-click',
      '⌘`',
    ])
    expect(['Mod-k', 'Mod-Shift-z', 'Mod-Alt-m', 'Mod-Enter', 'Mod-click'].map((s) => keys(s, false))).toEqual([
      'Ctrl+K',
      'Ctrl+Shift+Z',
      'Ctrl+Alt+M',
      'Ctrl+Enter',
      'Ctrl+click',
    ])
  })
})
