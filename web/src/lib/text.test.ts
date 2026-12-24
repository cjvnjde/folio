import { expect, it } from 'vitest'
import { decode, encode } from './text'

const bytes = (...values: number[]) => new Uint8Array(values).buffer

it('keeps the byte order mark of a file out of its text', async () => {
  const file = bytes(0xef, 0xbb, 0xbf, 0x61)
  const { text, marked } = decode(file)
  expect({ text, marked }).toEqual({ text: 'a', marked: true })
  expect(await encode('a', marked).arrayBuffer()).toEqual(file)
  expect(decode(bytes(0x61))).toEqual({ text: 'a', marked: false })
})

it('refuses text that it could not save as it was', () => {
  // "é" in Latin-1.
  expect(() => decode(bytes(0x63, 0xe9))).toThrow('its text is not in UTF-8')
})
