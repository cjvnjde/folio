import { describe, expect, it } from 'vitest'
import { keyTarget } from './whiteboardKeys'

const target = (key: string, held: object = {}) =>
  keyTarget({ key, code: '', altKey: false, ctrlKey: false, metaKey: false, ...held }, 'VHR')

describe('keys over an open drawing', () => {
  it('gives the drawing the keys of its tools and of editing', () => {
    for (const key of ['r', 'V', '2', ' ', 'Delete', 'ArrowLeft', 'Escape'])
      expect(target(key)).toBe('drawing')
    for (const key of ['z', 'c', 'v', 'a', 'd', 'g', '='])
      expect(target(key, { metaKey: true })).toBe('drawing')
  })

  it('keeps the shortcuts of the workspace', () => {
    expect(target('k', { metaKey: true })).toBe('workspace')
    expect(target('S', { ctrlKey: true })).toBe('workspace')
    expect(target('.', { metaKey: true })).toBe('workspace')
    // On a Russian keyboard, the place of the key counts.
    expect(target('л', { metaKey: true, code: 'KeyK' })).toBe('workspace')
  })

  it('leaves out tools and windows that Folio has no button for', () => {
    for (const key of ['?', 'n', 'k', '9']) expect(target(key)).toBe('nobody')
    expect(target('/', { metaKey: true })).toBe('nobody')
    expect(target('Backspace', { metaKey: true })).toBe('nobody')
    expect(target('®', { altKey: true })).toBe('nobody')
  })
})
