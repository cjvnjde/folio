// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers()
})
afterEach(() => vi.useRealTimers())

/** The module as it is after a reload of the page. */
async function reload() {
  vi.resetModules()
  return import('./drawnSizes')
}
const storedText = () => localStorage.getItem('folio.drawnSizes')

it('has the sizes after a reload, without what they belong to', async () => {
  const before = await reload()
  before.openDrawn(true)
  before.keepDrawn('Trips\nA secret table', 270.04)
  before.keepDrawn('photo', 1200, 800)
  vi.runAllTimers()
  expect(storedText()).not.toMatch(/secret|photo/)

  const after = await reload()
  expect(after.drawnSize('photo')).toBeUndefined()
  after.openDrawn(true)
  expect(after.drawnSize('Trips\nA secret table')).toEqual([270])
  expect(after.drawnSize('photo')).toEqual([1200, 800])
  expect(after.drawnSize('Trips')).toBeUndefined()
})

it('stores what is new when the page goes, and nothing that it has already', async () => {
  const { keepDrawn, openDrawn } = await reload()
  openDrawn(true)
  keepDrawn('photo', 1200, 800)
  expect(storedText()).toBeNull()
  window.dispatchEvent(new Event('pagehide'))
  expect(storedText()).toContain('[1200,800]')

  localStorage.clear()
  keepDrawn('photo', 1200, 800)
  keepDrawn('nothing', 0, 0)
  vi.runAllTimers()
  expect(storedText()).toBeNull()
})

it('keeps what another tab stored meanwhile', async () => {
  const one = await reload()
  one.openDrawn(true)
  const two = await reload()
  two.openDrawn(true)
  one.keepDrawn('a', 10)
  two.keepDrawn('b', 20)
  vi.runAllTimers()
  const later = await reload()
  later.openDrawn(true)
  expect([later.drawnSize('a'), later.drawnSize('b')]).toEqual([[10], [20]])
})

it('leaves nothing in the browser of a device that does not stay signed in', async () => {
  const before = await reload()
  before.openDrawn(true)
  before.keepDrawn('photo', 1200, 800)
  vi.runAllTimers()

  const { drawnSize, keepDrawn, openDrawn } = await reload()
  openDrawn(false)
  expect(storedText()).toBeNull()
  keepDrawn('table', 300)
  vi.runAllTimers()
  window.dispatchEvent(new Event('pagehide'))
  expect(storedText()).toBeNull()
  expect(drawnSize('table')).toEqual([300])
})

it('forgets all of them when the owner signs out', async () => {
  const { clearDrawn, drawnSize, keepDrawn, openDrawn } = await reload()
  openDrawn(true)
  keepDrawn('photo', 1200, 800)
  vi.runAllTimers()
  keepDrawn('table', 300)
  clearDrawn()
  vi.runAllTimers()
  expect([drawnSize('photo'), drawnSize('table'), storedText()]).toEqual([undefined, undefined, null])
})

it('keeps the latest ones when there are too many', async () => {
  const { drawnSize, keepDrawn, openDrawn } = await reload()
  openDrawn(true)
  for (let i = 0; i <= 2000; i++) keepDrawn(`block ${i}`, 100 + i)
  expect(drawnSize('block 0')).toBeUndefined()
  expect(drawnSize('block 1')).toEqual([101])
  vi.runAllTimers()
  expect(JSON.parse(storedText()!)).toHaveLength(2000)
})

it.each(['{', '{}', '[1, ["a"], ["b", []], ["c", ["x"]], ["d", [0]], null]'])(
  'starts anew when the browser has %j',
  async (damaged) => {
    localStorage.setItem('folio.drawnSizes', damaged)
    const { drawnSize, openDrawn } = await reload()
    expect(() => openDrawn(true)).not.toThrow()
    for (const key of ['a', 'b', 'c', 'd']) expect(drawnSize(key)).toBeUndefined()
  },
)
