// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { exchangeState, keepState, openState, readState, stateEntries, stateWaits } from './appState'
import { FakeServer, session } from './testing'

const own = session('before')
const app = `folio.${own.vaultId}.`
const sidebar = `folio:${own.vaultId}:${own.ownerId}:${own.deviceId}:`
const put = (key: string, value: unknown) =>
  localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value))
const earlier = () => Object.keys(localStorage).filter((key) => !key.startsWith('folio.state'))

beforeEach(() => localStorage.clear())

it('brings over what an earlier version kept in this browser', () => {
  put(app + 'preferences', { theme: 'dark', width: 300, side: 'Chat', chatBeside: true, left: false })
  put(app + 'last', 'trip')
  put(app + 'scroll.trip', { at: 500, gap: -20 })
  put(sidebar + 'sort', 'edited')
  put(sidebar + 'view', 'chats')
  put(sidebar + 'chats-kind', 'helpers')
  put(sidebar + 'recent', '1')
  put(sidebar + 'expanded', ['plans', 'notes'])
  put(sidebar + 'opened', { trip: 1700 })
  put('folio.paper.pdf', [3, 0.5])
  put('folio.paper.pdf.chosen', [['a', 1]])
  put('folio.view-groups.trip', ['Done'])
  put('folio.tools.paint', ['line'])
  put('folio.pictureColors', ['#123456'])
  put('folio.properties.open', '1')
  openState(own)
  const kept = {
    'prefs.theme': 'dark',
    'prefs.width': 300,
    'prefs.left': false,
    last: 'trip',
    'scroll:trip': { at: 500, gap: -20 },
    sort: 'edited',
    sidebar: 'chats',
    chats: 'helpers',
    recent: true,
    'opened:trip': 1700,
    'paper:pdf': [3, 0.5],
    'chosen:pdf': [['a', 1]],
    'groups:trip': ['Done'],
    'tools.paint': ['line'],
    colors: ['#123456'],
    properties: true,
  }
  for (const [key, value] of Object.entries(kept)) expect([key, readState(key)]).toEqual([key, value])
  expect(stateEntries('folder').sort()).toEqual(['notes', 'plans'])
  // The chat of each note has its own place now, and starts at the bottom.
  expect([readState('prefs.chatBeside'), readState('prefs.side')]).toEqual([undefined, undefined])
  expect(earlier()).toEqual([])
})

it('has nothing to say in a browser where there was nothing', () => {
  openState(own)
  expect(localStorage).toHaveLength(0)
  expect(stateWaits()).toBe(false)
})

it('knows the pages of the first versions, which were narrow or wide', () => {
  put(app + 'preferences', { wide: true })
  openState(own)
  expect(readState('prefs.contentWidth')).toBe('wide')
  expect(readState('prefs.wide')).toBeUndefined()
})

it('does not take the place of what was chosen since', async () => {
  const server = new FakeServer(own)
  server.leave({ name: 'prefs.theme', value: '"light"' })
  put(app + 'preferences', { theme: 'dark', fontSize: 18 })
  put(sidebar + 'sort', 'edited')
  keepState('sort', 'name')
  openState(own)
  expect(readState('sort')).toBe('name')
  const ages: number[] = []
  server.intercept = (_path, { method, body }) => {
    if (method === 'POST')
      for (const { name, age } of (JSON.parse(body as string) as { changes: { name: string; age: number }[] })
        .changes)
        if (name.startsWith('prefs.')) ages.push(age)
    return undefined
  }
  await exchangeState(own.vaultId, new AbortController().signal)
  // Older than any choice, so the server prefers its own.
  expect(ages).toHaveLength(2)
  for (const age of ages) expect(age).toBeGreaterThan(50 * 365 * 24 * 3_600_000)
  vi.unstubAllGlobals()
})

it('leaves nothing in a browser that is not trusted, and does without what is damaged', () => {
  put(app + 'preferences', '{"theme":')
  put(sidebar + 'expanded', { a: 1 })
  put(sidebar + 'opened', '7')
  put('folio.properties.open', '1')
  openState({ ...own, trusted: false })
  expect(localStorage).toHaveLength(0)
  expect([readState('properties'), readState('prefs.theme'), stateEntries('folder')]).toEqual([
    true,
    undefined,
    [],
  ])
  openState(own)
})
