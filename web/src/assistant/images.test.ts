import { expect, it, vi } from 'vitest'
import type { Entry, AssistantProps, Thread } from '../types'
import { editImage, imageTarget } from './images'

const asset: Entry = {
  id: 'pic',
  path: 'files/My cat.png',
  kind: 'asset',
  revision: 2,
  size: 128,
  hash: 'one',
}
const path = 'pets/Ideas.md'

it('replaces only the destination of a local image and preserves titles and wiki sizes', () => {
  const md = imageTarget('![cat](../files/My%20cat.png "A portrait")', path, [asset])
  expect(md?.entry).toBe(asset)
  expect(md?.replace('pets/new (1).png')).toBe('![cat](new%20%281%29.png "A portrait")')
  const wiki = imageTarget('![[files/My cat.png|360]]', path, [asset])
  expect(wiki?.replace('pets/assets/New image.jpeg')).toBe('![[./assets/New%20image.jpeg|360]]')
})

it('rejects non-image, remote, deleted, ambiguous and partial targets', () => {
  const other = { ...asset, id: 'other', path: 'new/My cat.png' }
  for (const quote of [
    '![x](https://example.org/photo.png)',
    '![[My cat.png]]',
    '[cat](../files/My%20cat.png)',
    '![[files/My cat.png]] more',
    '![[files/My cat.png]]![[files/My cat.png]]',
  ])
    expect(imageTarget(quote, path, [asset, other])).toBeUndefined()
  expect(imageTarget('![[files/My cat.png]]', path, [{ ...asset, deleted: true }])).toBeUndefined()
})

it('stops before sending a request for an attachment that changed while the comment was syncing', async () => {
  const quote = '![[files/My cat.png]]'
  const thread = { id: 'a', documentId: 'doc', from: 0, to: quote.length, quote, status: 'open' } as Thread
  const props = {
    vault: { doc: { id: 'doc', text: quote, path, threads: [thread] }, entries: [{ ...asset, hash: 'two' }] },
  } as AssistantProps
  const fetch = vi.spyOn(globalThis, 'fetch')
  try {
    await expect(
      editImage(() => props, thread, asset, 'Add a hat', new AbortController().signal),
    ).rejects.toThrow(/changed/)
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    fetch.mockRestore()
  }
})
