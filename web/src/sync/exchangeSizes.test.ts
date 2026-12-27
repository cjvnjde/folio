// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearSizes,
  isGone,
  keepSizes,
  openSizes,
  readSizes,
  sizeCursor,
  sizesWait,
  watchSizes,
  whenChosen,
  type Kept,
} from './blockSizes'
import { exchangeSizes } from './exchangeSizes'
import { FakeServer, session } from './testing'

const note = 'trip'
const key = `folio.previewSizes.${note}`
let server: FakeServer

beforeEach(() => {
  server = new FakeServer(session('sizes'))
})
afterEach(() => {
  openSizes(true)
  localStorage.clear()
  vi.unstubAllGlobals()
})

const picture = (file: string, width: number, more: Partial<Kept> = {}): Kept => ({
  id: crypto.randomUUID(),
  kind: 'embed',
  from: 0,
  to: 10,
  file,
  nth: 0,
  width,
  height: 0,
  ...more,
})
const kept = () => readSizes(note).flatMap((one) => (isGone(one) ? [] : one))
const widths = () => Object.fromEntries(kept().map(({ file, width }) => [file, width]))
const sync = () => exchangeSizes('vault', new AbortController().signal)

/** Chooses a width for a picture as an open note does it, or takes it away. */
function choose(file: string, width?: number) {
  const before = kept().find((one) => one.file === file)
  const others = readSizes(note).filter((one) => one.id !== before?.id)
  if (width) keepSizes(note, [...others, picture(file, width, before && { id: before.id })])
  else keepSizes(note, [...others, { id: before!.id, gone: true }])
}
/** The text above a picture got longer. */
const move = (file: string, from: number) =>
  keepSizes(
    note,
    kept().map((one) => (one.file === file ? { ...one, from, to: from + 10, moved: true } : one)),
  )

/** A browser. What it keeps is only there while something runs in it. */
function device() {
  let own: [string, string][] = []
  return async <T>(work: () => T) => {
    for (const [name, value] of own) localStorage.setItem(name, value)
    const result = await work()
    own = Object.entries(localStorage)
    localStorage.clear()
    return result
  }
}

describe('the size of a block', () => {
  it('is the same on all devices, also when it is changed or taken away', async () => {
    const [laptop, phone] = [device(), device()]
    await phone(sync)
    await laptop(() => choose('a.png', 300))
    await laptop(sync)
    await phone(sync)
    expect(await phone(widths)).toEqual({ 'a.png': 300 })
    await phone(() => choose('a.png', 200))
    await phone(sync)
    await laptop(sync)
    expect(await laptop(widths)).toEqual({ 'a.png': 200 })
    await laptop(() => choose('a.png'))
    await laptop(sync)
    await phone(sync)
    expect(await phone(widths)).toEqual({})
    // Nothing is left to say.
    expect(await laptop(() => localStorage.getItem(key))).toBeNull()
  })

  it('is the one that arrives last, when two devices choose one', async () => {
    const [laptop, phone] = [device(), device()]
    await laptop(() => choose('a.png', 300))
    await laptop(sync)
    await phone(sync)
    await phone(() => choose('a.png', 200))
    await laptop(() => choose('a.png', 400))
    await laptop(sync)
    await phone(sync)
    await laptop(sync)
    expect([await laptop(widths), await phone(widths)]).toEqual([{ 'a.png': 200 }, { 'a.png': 200 }])
  })

  it('stays with a block that moved on another device', async () => {
    const [laptop, phone] = [device(), device()]
    await laptop(() => choose('a.png', 300))
    await laptop(sync)
    await phone(sync)
    await phone(() => choose('a.png', 200))
    await laptop(() => move('a.png', 50))
    await phone(sync)
    await laptop(sync)
    await phone(sync)
    for (const use of [laptop, phone])
      expect(await use(kept)).toMatchObject([{ from: 50, to: 60, width: 200, sent: true }])
  })

  it('does not come back when another device only moved the block', async () => {
    const [laptop, phone] = [device(), device()]
    await laptop(() => choose('a.png', 300))
    await laptop(sync)
    await phone(sync)
    await laptop(() => choose('a.png'))
    await phone(() => move('a.png', 50))
    await laptop(sync)
    await phone(sync)
    await laptop(sync)
    expect([await laptop(widths), await phone(widths)]).toEqual([{}, {}])
  })
})

describe('an exchange', () => {
  it('sends only what the server does not have', async () => {
    choose('a.png', 300)
    expect(sizesWait()).toBe(true)
    await sync()
    expect(sizesWait()).toBe(false)
    server.requests.length = 0
    await sync()
    expect(server.requests).toEqual(['/api/sizes?after=0'])
    expect(server.sizes).toHaveLength(1)
    await sync()
    expect(server.requests.at(-1)).toBe('/api/sizes?after=1')
  })

  it('tries again after trouble', async () => {
    server.intercept = () => Promise.reject(new TypeError('offline'))
    choose('a.png', 300)
    await expect(sync()).rejects.toThrow('cannot be reached')
    expect(sizesWait()).toBe(true)
    // It got the news, but could not send its own.
    server.intercept = (_path, { method }) =>
      method === 'POST' ? Promise.reject(new TypeError('offline')) : undefined
    await expect(sync()).rejects.toThrow('cannot be reached')
    expect(sizesWait()).toBe(true)
    server.intercept = () => undefined
    await sync()
    expect(server.sizes).toMatchObject([{ entry: note, place: { file: 'a.png' }, size: { width: 300 } }])
  })

  it('keeps a size waiting that was chosen while an older one was on its way', async () => {
    choose('a.png', 300)
    server.intercept = (_path, { method }) => {
      if (method === 'POST' && widths()['a.png'] === 300) choose('a.png', 310)
      return undefined
    }
    await sync()
    expect(server.sizes[0].size?.width).toBe(300)
    expect([widths(), sizesWait()]).toEqual([{ 'a.png': 310 }, true])
    await sync()
    expect(server.sizes[0].size?.width).toBe(310)
    expect(sizesWait()).toBe(false)
  })

  it('sends many in several requests', async () => {
    const files = Array.from({ length: 250 }, (_, i) => picture(`${i}.png`, 100 + i))
    keepSizes(note, files)
    await sync()
    expect(server.sizes).toHaveLength(250)
    expect(server.requests).toHaveLength(3)
  })

  it('tells an open note about news, but not about what it chose itself', async () => {
    const heard = vi.fn(),
      send = vi.fn()
    const stops = [watchSizes(note, heard), whenChosen(send)]
    choose('a.png', 300)
    expect(send).toHaveBeenCalledTimes(1)
    await sync()
    expect(heard).not.toHaveBeenCalled()
    const [{ id, place }] = server.sizes
    server.resize({ entry: note, id, place, size: { width: 90, height: 0 } })
    server.resize({ entry: 'other', id: 'b', place, size: { width: 80, height: 0 } })
    await sync()
    expect(heard).toHaveBeenCalledTimes(1)
    // It has nothing to send because of it.
    expect(send).toHaveBeenCalledTimes(1)
    for (const stop of stops) stop()
  })
})

describe('the first exchange of a device', () => {
  it('gives the server what it does not have, and takes its sizes for the others', async () => {
    server.resize({
      entry: note,
      id: 'theirs',
      place: { kind: 'embed', from: 5, to: 15, file: 'a.png', nth: 0 },
      size: { width: 120, height: 0 },
    })
    keepSizes(note, [picture('a.png', 300), picture('b.png', 400)])
    await sync()
    expect(widths()).toEqual({ 'a.png': 120, 'b.png': 400 })
    expect(server.sizes.map(({ place, size }) => [place?.file, size?.width])).toEqual([
      ['a.png', 120],
      ['b.png', 400],
    ])
  })

  it('shares what an older version of the app kept, which had no IDs', async () => {
    const { id: _id, ...old } = picture('a.png', 300)
    const { file: _file, nth: _nth, ...oldest } = { ...old, from: 40, to: 50, width: 200 }
    localStorage.setItem(key, JSON.stringify([old, oldest, { width: 'damaged' }, null]))
    expect(kept().map(({ width }) => width)).toEqual([300, 200])
    await sync()
    expect(server.sizes.map(({ size }) => size?.width)).toEqual([300, 200])
    const ids = server.sizes.map(({ id }) => id)
    expect(new Set(ids).size).toBe(2)
    expect(ids.join()).not.toContain('@')
    expect(kept().map(({ id }) => id)).toEqual(ids)
  })

  it('happens again when the server got an older state back', async () => {
    choose('a.png', 300)
    await sync()
    choose('b.png', 200)
    await sync()
    expect(sizeCursor('vault')).toBe(1)
    await sync()
    expect(sizeCursor('vault')).toBe(2)
    server.sizes = server.sizes.filter(({ cursor }) => cursor === 1)
    server.sizeCursor = 1
    await sync()
    expect(widths()).toEqual({ 'a.png': 300, 'b.png': 200 })
    expect(server.sizes.map(({ size }) => size?.width)).toEqual([300, 200])
  })
})

describe('what a browser keeps', () => {
  it('is nothing when the owner does not stay signed in', async () => {
    choose('a.png', 300)
    openSizes(false)
    expect(localStorage).toHaveLength(0)
    choose('b.png', 200)
    await sync()
    expect(widths()).toEqual({ 'a.png': 300, 'b.png': 200 })
    expect(server.sizes).toHaveLength(2)
    expect(localStorage).toHaveLength(0)
    openSizes(true)
    expect(widths()).toEqual({ 'a.png': 300, 'b.png': 200 })
    expect(localStorage.getItem(key)).toContain('b.png')
  })

  it('is gone after signing out', async () => {
    choose('a.png', 300)
    await sync()
    clearSizes()
    expect(localStorage).toHaveLength(0)
    openSizes(false)
    choose('a.png', 300)
    clearSizes()
    expect(widths()).toEqual({})
  })

  it('is not more than what a note can need', () => {
    keepSizes(
      note,
      Array.from({ length: 305 }, (_, i) => picture(`${i}.png`, 100)),
    )
    expect(kept()).toHaveLength(300)
    expect(kept()[0].file).toBe('5.png')
  })

  it('can be damaged', () => {
    localStorage.setItem(key, '[{')
    expect(readSizes(note)).toEqual([])
    localStorage.setItem(key, '{}')
    expect(readSizes(note)).toEqual([])
  })
})
