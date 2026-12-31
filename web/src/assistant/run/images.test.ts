import { describe, expect, it, vi } from 'vitest'
import type { Entry } from '../../api'
import * as tools from '../../editor/drawing/drawing'
import type { AssistantProps } from '../state/types'
import { commentImage, drawOn } from './images'
import { imageTarget, isImageReference, isVideoReference } from '../../editor/media/imageReference'

vi.mock('../../editor/drawing/drawing', () => ({
  openPicture: vi.fn(),
  change: vi.fn(),
  renderPicture: vi.fn(),
}))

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
  expect(wiki?.replace('pets/assets/New image (2).jpeg')).toBe('![[./assets/New image (2).jpeg|360]]')
  expect(wiki?.replace('files/50% [draft].png')).toBe('![[../files/50%25 %5Bdraft%5D.png|360]]')
  expect(
    imageTarget('![[../files/50%25 %5Bdraft%5D.png]]', path, [{ ...asset, path: 'files/50% [draft].png' }])
      ?.entry.id,
  ).toBe(asset.id)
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

it('tells an image the assistant can look at from one it cannot, and from other passages', () => {
  const image = (fields: Partial<Entry>) =>
    commentImage('![cat](../files/My%20cat.png)', path, [{ ...asset, ...fields }])
  expect(image({ hash: 'h' })).toMatchObject({ file: { path: asset.path } })
  expect(image({ hash: '' })).toEqual({})
  expect(image({ hash: 'h', size: 17 * 1024 ** 2 })).toEqual({})
  expect(commentImage('![cat](https://example.org/cat.png)', path, [asset])).toEqual({})
  expect(commentImage('A cat', path, [asset])).toBeUndefined()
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

it('tells a video from an image', () => {
  expect(isVideoReference('![[Trip.MOV|500]]')).toBe(true)
  expect(isVideoReference('![trip](../files/My%20trip.mp4)')).toBe(true)
  expect(isImageReference('![trip](../files/My%20trip.mp4)')).toBe(false)
  expect(isVideoReference('![cat](cat.gif)')).toBe(false)
  expect(isVideoReference('See ![[Trip.mp4]]')).toBe(false)
  for (const link of ['https://youtu.be/aqz-KE-bpKQ', 'https://example.org/trip.mp4?download=1']) {
    expect(isVideoReference(`![trip](${link})`)).toBe(true)
    expect(isImageReference(`![trip](${link})`)).toBe(false)
  }
})

describe('a drawing', () => {
  const quote = '<img src="../files/My%20cat.png" width="360">'
  const drawing = { marks: [{ kind: 'line' as const, points: [] }] }
  const edit = { draw: drawing, from: 7, to: 7 + quote.length, expected: quote, replacement: quote }
  const copy = { ...asset, id: 'new', path: 'pets/assets/new cat.png', hash: 'new' }
  function workspace() {
    const props = {
      session: { assets: 'pets/assets' },
      vault: {
        entries: [asset, copy],
        upload: vi.fn(async () => copy),
        assetURL: vi.fn(async () => 'blob:cat'),
      },
    } as unknown as AssistantProps
    return props
  }
  const { signal } = new AbortController()
  const size = { width: 400, height: 300 }
  const layout = { turn: 0, mirror: false }

  it('becomes a copy that takes the place of the picture, with links to both', async () => {
    vi.mocked(tools.openPicture).mockResolvedValue({
      url: 'blob:x',
      edits: { objects: [], layout },
      base: asset,
      size,
    } as never)
    vi.mocked(tools.change).mockReturnValue([{}])
    vi.mocked(tools.renderPicture).mockResolvedValue(new File([], 'new cat.png'))
    const { edit: made, links } = await drawOn(workspace(), path, asset, edit, signal)
    expect(tools.change).toHaveBeenLastCalledWith([], drawing, { x: 0, y: 0, ...size })
    expect(made.expected).toBe('../files/My%20cat.png')
    expect(quote.slice(0, made.from - 7) + made.replacement + quote.slice(made.to - 7)).toBe(
      '<img src="assets/new%20cat.png" width="360">',
    )
    expect(links).toBe('[Original image](../files/My%20cat.png) · [Edited copy](assets/new%20cat.png)')
  })

  it('makes room for the original when no mark is left', async () => {
    const props = workspace()
    vi.mocked(tools.openPicture).mockResolvedValue({
      url: 'blob:x',
      edits: { objects: [{}], layout },
      base: copy,
      size,
    } as never)
    vi.mocked(tools.change).mockReturnValue([])
    const { edit: made, links } = await drawOn(props, path, asset, edit, signal)
    expect(props.vault.upload).not.toHaveBeenCalled()
    expect(made.replacement).toBe('assets/new%20cat.png')
    expect(links).toBe('Removed the drawing. [Original image](assets/new%20cat.png)')
  })

  it('goes on what a cropped picture shows, and leaves the crop when its last mark is gone', async () => {
    const crop = { x: 100, y: 50, width: 200, height: 100 }
    const cropped = { turn: 0, mirror: false, crop }
    vi.mocked(tools.openPicture).mockResolvedValue({
      url: 'blob:x',
      edits: { objects: [{}], layout: cropped },
      base: copy,
      size,
    } as never)
    vi.mocked(tools.change).mockReturnValue([])
    await drawOn(workspace(), path, asset, edit, signal)
    expect(tools.change).toHaveBeenLastCalledWith([{}], drawing, crop)
    expect(tools.renderPicture).toHaveBeenLastCalledWith(expect.anything(), { objects: [], layout: cropped })
  })
})
