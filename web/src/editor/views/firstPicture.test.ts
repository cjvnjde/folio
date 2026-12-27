import { describe, expect, it } from 'vitest'
import type { Entry } from '../../api'
import { firstPicture } from './firstPicture'

const entries = [
  'Trips/assets/a b.png',
  'Trips/assets/b.jpg',
  'Plan.excalidraw',
  'one/same.png',
  'two/same.png',
].map((path) => ({ id: path, path, kind: 'asset' }) as Entry)
const found = (text: string) => {
  const picture = firstPicture(text, 'Trips/Oslo.md', entries)
  return picture?.entry?.path ?? picture?.address
}

describe('firstPicture', () => {
  it('finds a picture in any syntax', () => {
    expect(found('Text\n\n![Hut](assets/a%20b.png) ![](assets/b.jpg)')).toBe('Trips/assets/a b.png')
    expect(found('- ![](<assets/a b.png>)')).toBe('Trips/assets/a b.png')
    expect(found('![[b.jpg|300]]')).toBe('Trips/assets/b.jpg')
    expect(found('| A |\n| - |\n| ![[b.jpg\\|300]] |')).toBe('Trips/assets/b.jpg')
    expect(found('<p align="center"><img width="10" src="assets/b.jpg"></p>')).toBe('Trips/assets/b.jpg')
    expect(found('Beside <img src="assets/b.jpg"> text')).toBe('Trips/assets/b.jpg')
    expect(found('![](https://example.com/a.webp?w=2)')).toBe('https://example.com/a.webp?w=2')
    expect(found('![www.example.com/a.png](assets/b.jpg)')).toBe('Trips/assets/b.jpg')
  })

  it('goes on after what is no picture or not there', () => {
    expect(
      found('![](gone.png)\n\n![[same.png]]\n\n![](clip.mp4)\n\n![[Plan.excalidraw]]\n\n![[b.jpg]]'),
    ).toBe('Trips/assets/b.jpg')
    expect(
      found('---\ncover: "![[b.jpg]]"\n---\n`![[b.jpg]]`\n\n```\n![[b.jpg]]\n```\n%%![[b.jpg]]%%'),
    ).toBeUndefined()
    expect(found('No picture! [link](assets/b.jpg)')).toBeUndefined()
  })
})
