// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearState,
  exchangeState,
  forgetState,
  keepState,
  latestState,
  openState,
  readState,
  shareState,
  stateEntries,
  stateShared,
  stateWaits,
  watchState,
  whenKept,
} from './appState'
import { FakeServer, session } from './testing'

let server: FakeServer

beforeEach(() => {
  server = new FakeServer(session('state'))
})
afterEach(() => {
  openState(session('state'))
  localStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const sync = () => exchangeState('vault', new AbortController().signal)
const onServer = () =>
  Object.fromEntries(
    server.state.map(({ name, entry, value }) => [
      entry ? `${name}:${entry}` : name,
      value && JSON.parse(value),
    ]),
  )
const offline = () => {
  server.intercept = (_path, { method }) =>
    method === 'POST' ? Promise.reject(new TypeError('offline')) : undefined
}
const online = () => {
  server.intercept = () => undefined
}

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

describe('how the app was left', () => {
  it('is the same on all devices', async () => {
    const [laptop, phone] = [device(), device()]
    await phone(sync)
    await laptop(() => {
      keepState('folder:plans', true)
      keepState('prefs.theme', 'dark')
      keepState('scroll:trip', { at: 500, gap: -20 })
    })
    await laptop(sync)
    await phone(sync)
    expect(await phone(() => [readState('prefs.theme'), readState('scroll:trip')])).toEqual([
      'dark',
      { at: 500, gap: -20 },
    ])
    expect(await phone(() => stateEntries('folder'))).toEqual(['plans'])
    await phone(() => keepState('folder:plans', undefined))
    await phone(sync)
    await laptop(sync)
    expect(await laptop(() => stateEntries('folder'))).toEqual([])
    // Nothing is left to say.
    expect(await laptop(() => localStorage.getItem('folio.state.folder:plans'))).toBeNull()
  })

  it('is what this device chose, while that is on its way', async () => {
    keepState('sidebar', 'chats')
    offline()
    server.leave({ name: 'sidebar', value: '"files"' })
    await expect(sync()).rejects.toThrow('cannot be reached')
    expect([readState('sidebar'), stateWaits()]).toEqual(['chats', true])
    online()
    await sync()
    expect([onServer().sidebar, stateWaits()]).toEqual(['chats', false])
  })

  it('says how long ago something was chosen, because the latest counts', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 })
    keepState('sort', 'edited')
    vi.setSystemTime(1_060_000)
    keepState('sidebar', 'chats')
    let sent: unknown
    server.intercept = (_path, { method, body }) => {
      if (method === 'POST') sent = JSON.parse(body as string)
      return undefined
    }
    await sync()
    expect(sent).toEqual({
      changes: [
        { name: 'sort', value: '"edited"', age: 60_000 },
        { name: 'sidebar', value: '"chats"', age: 0 },
      ],
    })
  })
})

describe('an exchange', () => {
  it('sends only what the server does not have', async () => {
    keepState('sort', 'edited')
    await sync()
    expect(onServer()).toEqual({ sort: 'edited' })
    server.requests.length = 0
    await sync()
    keepState('sort', 'edited')
    expect(stateWaits()).toBe(false)
    expect(server.requests).toEqual(['/api/state?after=1'])
  })

  it('keeps a change waiting that was made while an older one was on its way', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 })
    await sync()
    keepState('sort', 'edited')
    server.intercept = (_path, { method }) => {
      vi.setSystemTime(1_000_100)
      if (method === 'POST') keepState('sort', 'name')
      return undefined
    }
    await sync()
    expect([onServer().sort, readState('sort'), stateWaits()]).toEqual(['edited', 'name', true])
    online()
    await sync()
    expect([onServer().sort, readState('sort'), stateWaits()]).toEqual(['name', 'name', false])
  })

  it('sends many in several requests, and keeps to itself what is too long', async () => {
    for (let n = 0; n < 450; n++) keepState(`opened:n${n}`, n)
    keepState('chosen:paper', '€'.repeat(30_000))
    const posts: number[] = []
    server.intercept = (_path, { method, body }) => {
      if (method === 'POST') posts.push((JSON.parse(body as string) as { changes: [] }).changes.length)
      return undefined
    }
    await sync()
    expect(posts).toEqual([200, 200, 50])
    expect(server.state).toHaveLength(450)
    expect(stateWaits()).toBe(false)
    expect(readState('chosen:paper')).toHaveLength(30_000)
  })

  it('asks for the same again when there was no room for it', async () => {
    server.leave({ name: 'sort', value: '"edited"' })
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError')
    })
    await sync()
    full.mockRestore()
    expect(readState('sort')).toBeUndefined()
    await sync()
    expect(readState('sort')).toBe('edited')
  })

  it('never keeps the app from opening', async () => {
    server.leave({ name: 'sort', value: '"edited"' })
    server.intercept = () => Promise.reject(new TypeError('offline'))
    await latestState(session('state'))
    expect(readState('sort')).toBeUndefined()
    online()
    await latestState(session('state'))
    expect(readState('sort')).toBe('edited')
  })
})

describe('news', () => {
  it('come from other devices, and not from what this page changed itself', async () => {
    const heard = vi.fn(),
      send = vi.fn()
    const stops = [watchState(heard), whenKept(send)]
    keepState('sort', 'edited')
    expect(send).toHaveBeenCalledTimes(1)
    await sync()
    expect(heard).not.toHaveBeenCalled()
    server.leave({ name: 'sort', value: '"name"' }, { name: 'folder', entry: 'plans', value: 'true' })
    await sync()
    expect(heard.mock.calls).toEqual([
      ['sort', 'device'],
      ['folder:plans', 'device'],
    ])
    expect(send).toHaveBeenCalledTimes(1)
    for (const stop of stops) stop()
    server.leave({ name: 'sort', value: '"edited"' })
    await sync()
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('tell another tab from another device that the other tab heard of', () => {
    const heard = vi.fn()
    const stop = watchState(heard)
    const store = (oldValue: string | null, newValue: string | null, key = 'folio.state.sort') =>
      window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue }))
    store(null, '{"value":"edited","at":5}')
    // The server has it now.
    store('{"value":"edited","at":5}', '{"value":"edited"}')
    store('{"value":"edited"}', '{"value":"name"}')
    store('{"value":"name"}', null)
    store(null, '1', 'folio.stateCursor.vault')
    expect(heard.mock.calls).toEqual([
      ['sort', 'tab'],
      ['sort', 'device'],
      ['sort', 'device'],
    ])
    stop()
  })
})

describe('the first exchange of a device', () => {
  it('leaves what other devices chose, and adds what they do not have', async () => {
    localStorage.setItem('folio.state.sort', '{"value":"edited"}')
    localStorage.setItem('folio.state.recent', '{"value":true}')
    server.leave({ name: 'sort', value: '"name"' })
    await sync()
    expect(readState('sort')).toBe('name')
    expect(onServer()).toEqual({ sort: 'name', recent: true })
  })

  it('happens again when the server got an older state back', async () => {
    keepState('sort', 'edited')
    await sync()
    keepState('recent', true)
    await sync()
    server.state = server.state.filter(({ cursor }) => cursor === 1)
    server.stateCursor = 1
    await sync()
    expect(onServer()).toEqual({ sort: 'edited', recent: true })
  })
})

describe('a device with a state of its own', () => {
  it('neither changes the others nor follows them, and keeps what is chosen on it', async () => {
    keepState('sort', 'edited')
    await sync()
    shareState(false)
    const send = vi.fn()
    const stop = whenKept(send)
    keepState('sidebar', 'chats')
    keepState('sort', undefined)
    server.leave({ name: 'recent', value: 'true' })
    server.requests.length = 0
    await sync()
    expect(server.requests).toEqual([])
    expect([stateWaits(), send.mock.calls.length]).toEqual([false, 0])
    expect([readState('sidebar'), readState('sort'), readState('recent')]).toEqual([
      'chats',
      undefined,
      undefined,
    ])
    expect(onServer()).toEqual({ sort: 'edited', recent: true })
    stop()
  })

  it('takes over what the others have when it joins them again', async () => {
    keepState('sort', 'edited')
    keepState('prefs.theme', 'dark')
    await sync()
    shareState(false)
    keepState('sort', 'name')
    keepState('prefs.theme', undefined)
    keepState('scroll:trip', { at: 5, gap: 0 })
    const send = vi.fn()
    const stop = whenKept(send)
    shareState(true)
    expect([stateShared(), send.mock.calls.length]).toEqual([true, 1])
    await sync()
    expect([readState('sort'), readState('prefs.theme')]).toEqual(['edited', 'dark'])
    // Only what no other device has is new to them.
    expect(onServer()).toEqual({
      sort: 'edited',
      'prefs.theme': 'dark',
      'scroll:trip': { at: 5, gap: 0 },
    })
    stop()
  })

  it('is so in all of its tabs, and until the owner signs out', () => {
    const heard = vi.fn()
    const stop = watchState(heard)
    shareState(false)
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'folio.state.sort',
        oldValue: null,
        newValue: '{"value":"edited"}',
      }),
    )
    expect(heard.mock.calls).toEqual([['sort', 'tab']])
    stop()
    openState(session('state'))
    expect(stateShared()).toBe(false)
    clearState()
    openState(session('state'))
    expect(stateShared()).toBe(true)
  })
})

describe('what a browser keeps', () => {
  it('is nothing when the owner does not stay signed in', async () => {
    keepState('sort', 'edited')
    openState({ ...session('state'), trusted: false })
    expect(localStorage).toHaveLength(0)
    keepState('recent', true)
    await sync()
    expect([readState('sort'), onServer(), localStorage.length]).toEqual([
      'edited',
      { sort: 'edited', recent: true },
      0,
    ])
  })

  it('is gone after signing out, and with the note that it belongs to', async () => {
    keepState('scroll:trip', { at: 5, gap: 0 })
    keepState('beside:trip', true)
    keepState('beside:other', true)
    keepState('sort', 'edited')
    forgetState(['trip'])
    expect([stateEntries('scroll'), stateEntries('beside'), readState('sort')]).toEqual([
      [],
      ['other'],
      'edited',
    ])
    clearState()
    expect(localStorage).toHaveLength(0)
    // The page is still there until it loads again.
    keepState('sort', 'name')
    expect(localStorage).toHaveLength(0)
  })

  it('can be damaged', () => {
    for (const text of ['[{', '7', '"x"', 'null', '{}']) {
      localStorage.setItem('folio.state.sort', text)
      expect(readState('sort')).toBeUndefined()
    }
  })
})
