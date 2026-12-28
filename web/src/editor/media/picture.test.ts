// @vitest-environment jsdom
import '../testing/testDom'
import { afterEach, expect, it, vi } from 'vitest'
import { clearDrawn } from '../../sync/drawnSizes'
import { picture, type ImageOptions } from './picture'

afterEach(clearDrawn)

/** A picture whose address is not known yet. */
function open(options: Partial<ImageOptions> = {}) {
  const host = document.createElement('span')
  let resolve!: (url: string) => void, reject!: (error: Error) => void
  const url = new Promise<string>((...both) => ([resolve, reject] = both))
  picture(host, url, { alt: 'Lake', width: 0, ...options }, new AbortController().signal)
  const image = () => host.querySelector('img')!
  return {
    host,
    image,
    resolve,
    reject,
    /** The browser has loaded it, and knows its real size. */
    load: (width: number, height: number) => {
      Object.defineProperties(image(), { naturalWidth: { value: width }, naturalHeight: { value: height } })
      image().dispatchEvent(new Event('load'))
    },
    shape: () => [image().width, image().height, image().className],
  }
}

it('has the shape from the vault while its address is on the way', async () => {
  const { image, shape, resolve, load } = open({ size: [1200, 800], key: 'a' })
  expect(shape()).toEqual([1200, 800, 'fr-loading'])
  expect(image().src).toMatch(/^data:image\/svg/)
  resolve('blob:lake')
  await vi.waitUntil(() => image().src === 'blob:lake')
  expect(shape()).toEqual([1200, 800, 'fr-loading'])
  load(1200, 800)
  expect(shape()).toEqual([1200, 800, ''])
})

it('keeps a chosen width, with the height that belongs to it', () => {
  expect(open({ size: [1200, 800], width: 300 }).shape()).toEqual([300, 200, 'fr-loading'])
})

it('takes its real shape once it is there, and has it from the start the next time', async () => {
  const first = open({ key: 'b' })
  expect(first.shape()).toEqual([480, 320, 'fr-loading'])
  first.resolve('blob:lake')
  await vi.waitUntil(() => first.image().src === 'blob:lake')
  first.load(200, 500)
  expect(first.shape()).toEqual([200, 500, ''])
  expect(open({ key: 'b' }).shape()).toEqual([200, 500, 'fr-loading'])
})

it('says in its place why it could not be loaded', async () => {
  const { host, reject } = open()
  reject(new Error('You are offline'))
  await vi.waitUntil(() => host.textContent.includes('You are offline'))
  expect(host.querySelector('.fr-loading')).toBeNull()
})
