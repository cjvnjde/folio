// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KeptFold } from '../api'
import {
  changeSections,
  clearFolds,
  exchangeFolds,
  foldsWait,
  forgetFolds,
  keepFolds,
  openFolds,
  readFolds,
  watchFolds,
  whenFolded,
} from './folds'
import { FakeServer, session } from './testing'

const note = 'trip'
const key = `folio.folds.${note}`
let server: FakeServer

beforeEach(() => {
  server = new FakeServer(session('folds'))
})
afterEach(() => {
  openFolds(true)
  localStorage.clear()
  vi.unstubAllGlobals()
})

const turn = (section: string, turned = true) => keepFolds(note, [{ section, turned }])
const turned = () => [...readFolds(note)].sort()
const sync = () => exchangeFolds('vault', new AbortController().signal)
const theirs = (section: string, turned = true, entry = note): KeptFold => ({ entry, section, turned })
const onServer = () => server.folds.filter((one) => one.turned).map((one) => one.section)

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

describe('what is collapsed', () => {
  it('is the same on all devices', async () => {
    const [laptop, phone] = [device(), device()]
    await phone(sync)
    await laptop(() => turn('one'))
    await laptop(sync)
    await phone(sync)
    expect(await phone(turned)).toEqual(['one'])
    await phone(() => turn('one', false))
    await phone(sync)
    await laptop(sync)
    expect(await laptop(turned)).toEqual([])
    // Nothing is left to say.
    expect(await laptop(() => localStorage.getItem(key))).toBeNull()
  })

  it('comes together when two devices change it without a connection', async () => {
    const [laptop, phone] = [device(), device()]
    await laptop(() => ['both', 'laptop', 'last'].forEach((section) => turn(section)))
    await laptop(sync)
    await phone(sync)
    await laptop(() => (turn('both', false), turn('laptop', false), turn('last', false)))
    await phone(() => (turn('both', false), turn('phone'), turn('last', false), turn('last')))
    await laptop(sync)
    await phone(sync)
    await laptop(sync)
    // On the phone, 'last' was as before, so there was nothing to say about it.
    expect([await laptop(turned), await phone(turned)]).toEqual([['phone'], ['phone']])
  })

  it('is what this device chose, while that is on its way', async () => {
    turn('one')
    await sync()
    server.fold(theirs('one', false))
    server.fold(theirs('one'))
    turn('one', false)
    await sync()
    expect([turned(), onServer()]).toEqual([[], []])
  })
})

describe('an exchange', () => {
  it('sends only what the server does not have', async () => {
    turn('one')
    expect(foldsWait()).toBe(true)
    await sync()
    expect(foldsWait()).toBe(false)
    expect(onServer()).toEqual(['one'])
    server.requests.length = 0
    await sync()
    turn('one')
    expect(foldsWait()).toBe(false)
    expect(server.requests).toEqual(['/api/folds?after=0'])
    await sync()
    expect(server.requests.at(-1)).toBe('/api/folds?after=1')
  })

  it('tries again after trouble', async () => {
    server.intercept = (_path, { method }) =>
      method === 'POST' ? Promise.reject(new TypeError('offline')) : undefined
    turn('one')
    await expect(sync()).rejects.toThrow('cannot be reached')
    expect(foldsWait()).toBe(true)
    server.intercept = () => undefined
    await sync()
    expect(onServer()).toEqual(['one'])
  })

  it('keeps a change waiting that was made while an older one was on its way', async () => {
    turn('one')
    server.intercept = (_path, { method }) => {
      if (method === 'POST') turn('one', false)
      return undefined
    }
    await sync()
    expect([onServer(), foldsWait()]).toEqual([['one'], true])
    server.intercept = () => undefined
    await sync()
    expect([onServer(), foldsWait(), turned()]).toEqual([[], false, []])
  })

  it('sends many in several requests, and forgets the oldest of too many', async () => {
    for (const entry of ['a', 'b', 'c'])
      keepFolds(
        entry,
        Array.from({ length: 505 }, (_, i) => ({ section: `s${i}`, turned: true })),
      )
    expect(readFolds('a').has('s4')).toBe(false)
    await sync()
    expect(server.folds).toHaveLength(1500)
    expect(server.requests).toHaveLength(3)
  })

  it('tells an open note about news, but not about what it changed itself', async () => {
    const heard = vi.fn(),
      send = vi.fn()
    const stops = [watchFolds(note, heard), whenFolded(send)]
    turn('one')
    expect(send).toHaveBeenCalledTimes(1)
    await sync()
    expect(heard).not.toHaveBeenCalled()
    server.fold(theirs('two'), theirs('one', true, 'other'))
    await sync()
    expect(heard).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(1)
    // The assistant can change any note.
    changeSections(note, [{ section: 'two', turned: false }])
    expect(heard).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenCalledTimes(2)
    window.dispatchEvent(new StorageEvent('storage', { key }))
    window.dispatchEvent(new StorageEvent('storage', { key: 'folio.folds.other' }))
    expect(heard).toHaveBeenCalledTimes(3)
    for (const stop of stops) stop()
  })
})

describe('the first exchange of a device', () => {
  it('shares what an older version of the app kept in the browser', async () => {
    localStorage.setItem(key, JSON.stringify(['old', 'both', 7]))
    server.fold(theirs('both'), theirs('new'))
    expect(turned()).toEqual(['both', 'old'])
    await sync()
    expect(turned()).toEqual(['both', 'new', 'old'])
    expect(onServer().sort()).toEqual(['both', 'new', 'old'])
  })

  it('happens again when the server got an older state back', async () => {
    turn('one')
    await sync()
    turn('two')
    await sync()
    await sync()
    server.folds = server.folds.filter(({ cursor }) => cursor === 1)
    server.foldCursor = 1
    await sync()
    expect(turned()).toEqual(['one', 'two'])
    expect(onServer()).toEqual(['one', 'two'])
  })
})

describe('what a browser keeps', () => {
  it('is nothing when the owner does not stay signed in', async () => {
    turn('one')
    openFolds(false)
    expect(localStorage).toHaveLength(0)
    turn('two')
    await sync()
    expect([turned(), onServer(), localStorage.length]).toEqual([['one', 'two'], ['one', 'two'], 0])
    openFolds(true)
    expect(turned()).toEqual(['one', 'two'])
    expect(localStorage.getItem(key)).toContain('two')
  })

  it('is gone after signing out, and with its note', async () => {
    turn('one')
    keepFolds('other', [{ section: 'one', turned: true }])
    await sync()
    forgetFolds([note])
    expect(turned()).toEqual([])
    expect(foldsWait()).toBe(false)
    clearFolds()
    expect(localStorage).toHaveLength(0)
  })

  it('can be damaged', () => {
    for (const text of ['[{', '7', '{}', '{"turned":{},"sent":[1]}']) {
      localStorage.setItem(key, text)
      expect(turned()).toEqual([])
    }
  })
})
