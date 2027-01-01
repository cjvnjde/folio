// @vitest-environment jsdom
import '../testing/testDom'
import { expect, it, onTestFinished, vi } from 'vitest'
import { DocumentPictures } from './documentPictures'

/** A document with these pictures, of which each place counts as near the screen. */
function open(files: Record<string, string | undefined>) {
  let near: (element: Element) => void
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private readonly watched = new Set<Element>()
      constructor(tell: (places: Partial<IntersectionObserverEntry>[]) => void) {
        near = (target) => {
          if (this.watched.has(target)) tell([{ target, isIntersecting: true }])
        }
      }
      observe(element: Element) {
        this.watched.add(element)
      }
      unobserve(element: Element) {
        this.watched.delete(element)
      }
      disconnect() {
        this.watched.clear()
      }
    },
  )
  const fetched = vi.fn(async (url: string, { signal }: RequestInit) => {
    const name = new URL(url, 'http://folio').searchParams.get('name')!
    // The answer is on its way for a moment.
    await Promise.resolve()
    signal?.throwIfAborted()
    return files[name] === undefined
      ? Response.json({ error: 'There is no such picture.' }, { status: 404 })
      : new Response(files[name])
  })
  vi.stubGlobal('fetch', fetched)
  let made = 0
  const urls = new Set<string>()
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    const url = `blob:${++made}`
    urls.add(url)
    return url
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void urls.delete(url))
  const decode = vi.fn(async () => {})
  HTMLImageElement.prototype.decode = decode
  onTestFinished(() => void vi.restoreAllMocks())
  const pictures = new DocumentPictures('book')
  return {
    pictures,
    fetched,
    urls,
    decode,
    files,
    /** Shows a picture at a place of its own. */
    show: (name: string) => {
      const element = document.createElement('span')
      const ended = new AbortController()
      const drawn: string[] = []
      const draw = vi.fn((url: string | Promise<string>) => {
        if (typeof url === 'string') drawn.push(url)
        else
          url.then(
            (url) => drawn.push(url),
            () => drawn.push('failed'),
          )
      })
      pictures.show(element, name, draw, ended.signal)
      return { drawn, draw, near: () => near(element), end: () => ended.abort() }
    },
  }
}

it('loads a picture once for all its places, when one of them comes near the screen', async () => {
  const { show, fetched } = open({ 'a.png': 'a' })
  const [first, second] = [show('a.png'), show('a.png')]
  expect(fetched).not.toHaveBeenCalled()
  first.near()
  second.near()
  await vi.waitFor(() => expect([first.drawn, second.drawn]).toEqual([['blob:1'], ['blob:1']]))
  // It is there at once for the next place.
  const third = show('a.png')
  expect(third.drawn).toEqual(['blob:1'])
  third.near()
  expect(fetched).toHaveBeenCalledOnce()
})

it('keeps a picture that is the same in new content, and draws another one of the same name', async () => {
  const { show, pictures, files, fetched, urls, decode } = open({ 'a.png': 'a', 'b.png': 'b' })
  const [a, b] = [show('a.png'), show('b.png')]
  a.near()
  b.near()
  await vi.waitFor(() => expect([a.drawn, b.drawn]).toEqual([['blob:1'], ['blob:2']]))
  let decoded = () => {}
  decode.mockReturnValue(new Promise<void>((resolve) => (decoded = resolve)))
  files['b.png'] = 'B'
  pictures.changed()
  a.near()
  b.near()
  await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce())
  // The last one shows until the next one can take its place.
  expect(b.drawn).toEqual(['blob:2'])
  expect([...urls]).toEqual(['blob:1', 'blob:2', 'blob:3'])
  decoded()
  await vi.waitFor(() => expect(b.drawn).toEqual(['blob:2', 'blob:3']))
  expect(a.draw).toHaveBeenCalledOnce()
  expect(fetched).toHaveBeenCalledTimes(4)
  expect([...urls]).toEqual(['blob:1', 'blob:3'])
})

it('goes on with a picture that was on its way when new content came', async () => {
  const { show, pictures, fetched } = open({ 'a.png': 'a' })
  const a = show('a.png')
  a.near()
  pictures.changed()
  a.near()
  await vi.waitFor(() => expect(a.drawn).toEqual(['blob:1']))
  expect(fetched).toHaveBeenCalledTimes(2)
  expect(a.draw).toHaveBeenCalledOnce()
})

it('tries a picture again in new content, and keeps one that is not there any more', async () => {
  const { show, pictures, files } = open({ 'a.png': 'a' })
  const [a, b] = [show('a.png'), show('b.png')]
  a.near()
  b.near()
  await vi.waitFor(() => expect([a.drawn, b.drawn]).toEqual([['blob:1'], ['failed']]))
  Object.assign(files, { 'a.png': undefined, 'b.png': 'b' })
  pictures.changed()
  a.near()
  b.near()
  await vi.waitFor(() => expect(b.drawn).toEqual(['failed', 'blob:2']))
  expect(a.drawn).toEqual(['blob:1'])
})

it('releases what new content has no place for, and all of it in the end', async () => {
  const { show, pictures, files, urls, decode } = open({ 'a.png': 'a', 'b.png': 'b' })
  const [a, b] = [show('a.png'), show('b.png')]
  a.near()
  b.near()
  await vi.waitFor(() => expect(urls.size).toBe(2))
  // Another chapter shows. One can come back to this one, so its pictures stay.
  a.end()
  expect(urls.size).toBe(2)
  pictures.changed()
  expect([...urls]).toEqual(['blob:2'])
  // One that is ready only after the document was closed is not kept either.
  let decoded = () => {}
  decode.mockReturnValue(new Promise<void>((resolve) => (decoded = resolve)))
  files['b.png'] = 'B'
  b.near()
  await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce())
  pictures.close()
  expect([...urls]).toEqual(['blob:3'])
  decoded()
  await vi.waitFor(() => expect(urls.size).toBe(0))
  expect(b.drawn).toEqual(['blob:2'])
})
