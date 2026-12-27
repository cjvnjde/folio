import { describe, expect, it } from 'vitest'
import { beginHold, goOn, reachAt, stopsFor, stopsNear, type Hold } from './stops'

// Drags from one size through others, with as many pixels in each frame. Gives the sizes on the way.
function drag(from: number, to: number[], step: number, stops: number[]) {
  let hold = beginHold(from, 0)
  let asked = from
  const seen: Hold[] = [hold]
  for (const goal of to)
    while (asked !== goal) {
      asked += Math.sign(goal - asked) * Math.min(step, Math.abs(goal - asked))
      hold = goOn(hold, asked, hold.time + 16, stops)
      seen.push(hold)
    }
  return seen
}
const sizes = (seen: Hold[]) => seen.map(({ size }) => size)
const last = <T>(list: T[]) => list.at(-1)!

describe('a stop', () => {
  it('does not attract: the size is the one asked for until it is there', () => {
    for (const goal of [299, 298, 290]) {
      const seen = drag(200, [goal], 1, [300])
      expect(sizes(seen)).toEqual(Array.from({ length: goal - 199 }, (_, i) => 200 + i))
      expect(last(seen).stop).toBeUndefined()
    }
    expect(last(sizes(drag(400, [301], 1, [300])))).toBe(301)
  })

  it('holds what touches it, from either side', () => {
    for (const [from, to] of [
      [200, 300],
      [200, 310],
      [400, 300],
      [400, 290],
    ])
      expect(last(drag(from, [to], 1, [300]))).toMatchObject({ size: 300, stop: 300 })
  })

  it('lets go after a while, without a jump, and the size catches up with the pointer', () => {
    for (const [from, to] of [
      [200, 400],
      [400, 200],
    ]) {
      const seen = sizes(drag(from, [to], 1, [300]))
      const steps = seen.slice(1).map((size, i) => Math.abs(size - seen[i]))
      expect(Math.max(...steps)).toBeLessThanOrEqual(2)
      expect(seen.filter((size) => size === 300).length).toBeGreaterThan(12)
      expect(last(seen)).toBe(to)
    }
  })

  it('leaves every size possible, also those right beside it', () => {
    const passed = sizes(drag(200, [330, 280], 1, [300]))
    for (let size = 285; size < 316; size++) expect(passed).toContain(size)
  })

  it('never moves the edge against the pointer', () => {
    const there = sizes(drag(200, [330], 1, [300]))
    expect(there).toEqual(there.toSorted((a, b) => a - b))
    const back = sizes(drag(200, [330, 250], 1, [300])).slice(there.length)
    expect(back).toEqual(back.toSorted((a, b) => b - a))
  })

  it('holds again when one comes back to it', () => {
    expect(last(drag(200, [330, 300], 1, [300]))).toMatchObject({ size: 300, stop: 300 })
  })

  it('holds a slow drag longer than a faster one, and a fast one not at all', () => {
    const held = (step: number) => drag(200, [500], step, [300]).filter(({ stop }) => stop).length * step
    expect(held(1)).toBeGreaterThan(held(8))
    expect(held(8)).toBeGreaterThan(0)
    expect(held(40)).toBe(0)
    expect(reachAt(0)).toBeGreaterThan(reachAt(0.5))
    expect(reachAt(3)).toBe(0)
  })

  it('lets go at once of a drag that gets fast', () => {
    const slow = last(drag(200, [302], 1, [300]))
    expect(slow.stop).toBe(300)
    const fast = [330, 370, 410].reduce((hold, asked) => goOn(hold, asked, hold.time + 16, [300]), slow)
    expect(fast.stop).toBeUndefined()
    expect(fast.size).toBeGreaterThan(380)
  })

  it('lets go without a jump also when a slow drag gets faster', () => {
    const held = last(drag(200, [314], 1, [300]))
    expect(held.stop).toBe(300)
    // This is fast enough for a much shorter way, which it went before.
    const free = goOn(held, 322, held.time + 8, [300])
    expect(free.stop).toBeUndefined()
    expect(free.size).toBeGreaterThan(300)
    expect(free.size).toBeLessThanOrEqual(308)
  })

  it('does not keep a size that it has from the start', () => {
    expect(last(sizes(drag(300, [303], 1, [300])))).toBe(303)
    expect(last(sizes(drag(299.6, [302.6], 1, [300])))).toBe(303)
  })

  it('is met one after the other', () => {
    const stops = drag(200, [400], 1, [300, 305]).flatMap(({ stop }) => stop ?? [])
    expect([...new Set(stops)]).toEqual([300, 305])
  })
})

it('shows the next stop on each side from far away, and stronger the closer it is', () => {
  const stops = [200, 300, 400, 700]
  const near = (size: number) => stopsNear({ size }, stops)
  const shown = (size: number) => stops.filter((stop) => near(size).has(stop))
  expect(shown(320)).toEqual([300, 400])
  expect(near(320).get(300)).toBeGreaterThan(near(320).get(400)!)
  expect(near(380).get(400)).toBeGreaterThan(near(320).get(400)!)
  expect(near(300).get(300)).toBe(1)
  expect(shown(300)).toEqual([200, 300, 400])
  // Neither of them is close.
  expect(shown(550)).toEqual([])
  expect(shown(800)).toEqual([700])
  expect(stopsNear({ size: 300 }, []).size).toBe(0)
})

it('stops at parts of the text and at other pictures, each once', () => {
  // The last one is not loaded yet.
  expect(stopsFor(720, [200, 360.2, 512, 0])).toEqual([180, 240, 360, 480, 540, 720, 200, 512])
})
