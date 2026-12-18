import { expect, it, vi } from 'vitest'
import type { Entry, AssistantProps, Thread } from '../types'
import { editImage, imageTarget, isImageReference } from './images'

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

it('edits a single HTML image without rewriting other attributes or line endings', () => {
  const html = `<IMG alt="a > b" data-src="other.png"\r\n SRC = '../files/My%20cat.png' width=350 style="filter: hue-rotate(40deg)" />`
  const target = imageTarget(html, path, [asset])
  expect(target?.entry).toBe(asset)
  expect(target?.replace("pets/kitten's.png")).toBe(html.replace('../files/My%20cat.png', 'kitten%27s.png'))
  expect(imageTarget('<img src=../files/My%20cat.png>', path, [asset])?.entry).toBe(asset)
  for (const other of [
    html + html,
    html + ' more',
    '<img data-src="../files/My%20cat.png">',
    '<img src="../files/My%20cat.png" src="other.png">',
    '<img src="https://example.org/file.png">',
  ])
    expect(imageTarget(other, path, [asset])).toBeUndefined()
})

it('keeps unsupported image comments out of text editing without disabling diagrams or notes', () => {
  expect(isImageReference('![[Photo.webp|500]]')).toBe(true)
  expect(isImageReference('<img src="https://example.org/image">')).toBe(true)
  expect(isImageReference('![cat](../files/My%20cat.gif)')).toBe(true)
  expect(isImageReference('![[journal.md]]')).toBe(false)
  expect(isImageReference('```mermaid\ngraph LR\nA --> B\n```')).toBe(false)
})
