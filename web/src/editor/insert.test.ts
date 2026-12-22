import { describe, expect, it } from 'vitest'
import { pictureName } from './insert'

describe('the name of a generated picture', () => {
  it('comes from the first words of the prompt', () => {
    expect(pictureName('  A red canoe,\nat dawn. ')).toBe('A red canoe, at dawn')
    expect(pictureName('Озеро на світанку')).toBe('Озеро на світанку')
    expect(pictureName('A misty alpine lake at sunrise with a red canoe tied to a wooden dock')).toBe(
      'A misty alpine lake at sunrise with a red canoe tied to a',
    )
  })

  it('is a valid file name', () => {
    expect(pictureName('../notes: a/b\\c #1 [draft]?')).toBe('notes a b c 1 draft')
    expect(pictureName('x'.repeat(90))).toBe('x'.repeat(60))
    expect(pictureName('🎨 …')).toBe('Generated image')
  })
})
