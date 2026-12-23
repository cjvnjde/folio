import { afterEach, describe, expect, it, vi } from 'vitest'
import { keyboardMeter, touchMenu } from './typing'

describe('touchMenu', () => {
  afterEach(() => vi.unstubAllGlobals())
  const menu = (pointerType: string, button: number, coarse: boolean) => {
    vi.stubGlobal('matchMedia', () => ({ matches: coarse }))
    return touchMenu({ pointerType, button } as unknown as MouseEvent)
  }

  it('tells a long press from a released selection handle', () => {
    expect(menu('touch', -1, true)).toBe('press')
    expect(menu('mouse', -1, true)).toBe('handle')
  })

  it('leaves mice and keyboards alone', () => {
    expect(menu('mouse', 2, true)).toBe(null)
    expect(menu('mouse', 2, false)).toBe(null)
    // Control-click on a Mac, and the menu key.
    expect(menu('mouse', 0, false)).toBe(null)
    expect(menu('', -1, false)).toBe(null)
  })
})

describe('keyboardMeter', () => {
  it('tells a keyboard from a browser bar', () => {
    const open = keyboardMeter()
    expect(open(412, 780)).toBe(false)
    expect(open(412, 724)).toBe(false)
    expect(open(412, 440)).toBe(true)
    // A row of suggestions makes the keyboard a little taller.
    expect(open(412, 396)).toBe(true)
    expect(open(412, 780)).toBe(false)
  })

  it('learns the full height when the page grows', () => {
    const open = keyboardMeter()
    expect(open(412, 600)).toBe(false)
    expect(open(412, 900)).toBe(false)
    expect(open(412, 600)).toBe(true)
  })

  it('follows the keyboard when the phone turns', () => {
    const open = keyboardMeter()
    open(412, 780)
    expect(open(412, 440)).toBe(true)
    // The page has its new shape for a moment before the keyboard is back.
    expect(open(780, 360)).toBe(false)
    expect(open(780, 150)).toBe(true)
    expect(open(780, 360)).toBe(false)
    expect(open(412, 440)).toBe(true)
    expect(open(412, 780)).toBe(false)
  })
})
