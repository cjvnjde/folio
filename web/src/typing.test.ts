import { describe, expect, it } from 'vitest'
import { keyboardMeter } from './typing'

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
