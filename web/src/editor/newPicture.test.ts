import { afterEach, describe, expect, it, vi } from 'vitest'
import { linkPicture } from './newPicture'

describe('a picture from a link', () => {
  afterEach(() => vi.restoreAllMocks())

  it('is named after the video', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ title: 'Lake [4K]\n at  dawn' }),
    )
    expect(await linkPicture(' youtu.be/aqz-KE-bpKQ?t=5 ')).toBe(
      '![Lake \\[4K\\] at dawn](https://youtu.be/aqz-KE-bpKQ?t=5)',
    )
  })

  it('needs a web address', async () => {
    for (const text of ['a red canoe', 'canoe.md', 'javascript:alert(1)', 'https://'])
      await expect(linkPicture(text), text).rejects.toThrow('Enter a web address')
    await expect(linkPicture('https://me:secret@example.org/a.png')).rejects.toThrow('password')
  })
})
