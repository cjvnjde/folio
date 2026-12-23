import { expect, it, vi } from 'vitest'
import type { Entry, Thread } from '../api'
import type { AssistantProps } from './types'
import { commentImage, commentOnImage } from './images'
import { imageTarget, isImageReference, isVideoReference } from '../editor/imageReference'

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

it('stops before sending a request for an attachment that changed while the comment was syncing', async () => {
  const quote = '![[files/My cat.png]]'
  const thread = { id: 'a', documentId: 'doc', from: 0, to: quote.length, quote, status: 'open' } as Thread
  const props = {
    vault: { doc: { id: 'doc', text: quote, path, threads: [thread] }, entries: [{ ...asset, hash: 'two' }] },
  } as AssistantProps
  const fetch = vi.spyOn(globalThis, 'fetch')
  try {
    await expect(
      commentOnImage(() => props, thread, asset, 'Add a hat', new AbortController().signal),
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

// The picture itself is read before each request, to find marks on it.
const picture = 'blob:cat'
function respond(...responses: (Response | (() => Response))[]) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (url === picture) return new Response('no marks')
    const next = responses.shift()
    if (!next) throw new Error('Unexpected request')
    return typeof next === 'function' ? next() : next
  })
}
const sent = (fetch: ReturnType<typeof respond>) => fetch.mock.calls.filter(([url]) => url !== picture)

function pictureThread() {
  const quote = '<img src="../files/My%20cat.png" width="360">'
  const thread = {
    id: 'a',
    documentId: 'doc',
    from: 0,
    to: quote.length,
    quote,
    status: 'open',
    messages: [{ author: 'user', text: 'I like hats.' }],
  } as Thread
  const props = {
    session: { assets: 'pets/assets', ai: { model: 'vision', imageModel: 'paint' } },
    vault: {
      doc: { id: 'doc', text: quote, path, threads: [thread] },
      entries: [asset],
      upload: vi.fn(),
      assetURL: vi.fn(async () => picture),
    },
  } as unknown as AssistantProps
  return { thread, props }
}

it('answers a question in the same image thread without calling the image model', async () => {
  const { thread, props } = pictureThread()
  const fetch = respond(Response.json({ reply: 'Orange.' }))
  try {
    const answer = await commentOnImage(
      () => props,
      thread,
      asset,
      'What color is the cat?',
      new AbortController().signal,
    )
    expect(answer).toEqual({ reply: 'Orange.', edits: [] })
    expect(sent(fetch)).toHaveLength(1)
    expect(sent(fetch)[0][0]).toBe('/api/ai/image-comment')
    expect(JSON.parse(sent(fetch)[0][1]?.body as string)).toEqual({
      source: { id: asset.id, hash: asset.hash },
      prompt: 'What color is the cat?',
      history: [{ author: 'user', text: 'I like hats.' }],
    })
    expect(props.vault.upload).not.toHaveBeenCalled()
  } finally {
    fetch.mockRestore()
  }
})

it('rechecks the image after the vision turn and before requesting an edit', async () => {
  const { thread, props } = pictureThread()
  const fetch = respond(() => {
    props.vault.entries = [{ ...asset, hash: 'changed' }]
    return Response.json({ edit: 'Add a hat' })
  })
  try {
    await expect(
      commentOnImage(() => props, thread, asset, 'Add a hat', new AbortController().signal),
    ).rejects.toThrow(/changed/)
    expect(sent(fetch)).toHaveLength(1)
    expect(props.vault.upload).not.toHaveBeenCalled()
  } finally {
    fetch.mockRestore()
  }
})

it('applies a tool request to the verified image and patches just the destination', async () => {
  const { thread, props } = pictureThread()
  const copy = { ...asset, id: 'new', path: 'pets/assets/new hat.png', hash: 'new' }
  vi.mocked(props.vault.upload).mockImplementation(async () => {
    props.vault.entries = [asset, copy]
    return copy
  })
  const fetch = respond(
    Response.json({ edit: 'Add a red hat' }),
    new Response(new Blob(['sample'], { type: 'image/png' })),
  )
  const onEdit = vi.fn()
  try {
    const result = await commentOnImage(
      () => props,
      thread,
      asset,
      'Add it in red',
      new AbortController().signal,
      onEdit,
    )
    expect(onEdit).toHaveBeenCalledOnce()
    expect(sent(fetch)[1][0]).toBe('/api/ai/images')
    expect(JSON.parse(sent(fetch)[1][1]?.body as string)).toEqual({
      model: 'paint',
      prompt: 'Add a red hat',
      source: { id: 'pic', hash: 'one' },
    })
    expect(props.vault.upload).toHaveBeenCalledOnce()
    const [edit] = result.edits
    expect(edit.expected).toBe('../files/My%20cat.png')
    expect(thread.quote.slice(0, edit.from) + edit.replacement + thread.quote.slice(edit.to)).toBe(
      '<img src="assets/new%20hat.png" width="360">',
    )
  } finally {
    fetch.mockRestore()
  }
})
