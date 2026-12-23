import { expect, it } from 'vitest'
import { eachLimited } from './eachLimited'

const turn = () => new Promise((resolve) => setTimeout(resolve))

it('runs every task, four at a time', async () => {
  const done: number[] = []
  let running = 0,
    most = 0
  await eachLimited([...Array(10).keys()], async (item) => {
    most = Math.max(most, ++running)
    await turn()
    running--
    done.push(item)
  })
  expect(done.toSorted((a, b) => a - b)).toEqual([...Array(10).keys()])
  expect(most).toBe(4)
})

it('starts nothing new once a task has failed', async () => {
  const started: number[] = []
  const run = eachLimited([...Array(20).keys()], async (item) => {
    started.push(item)
    await turn()
    if (item === 1) throw new Error('No connection')
  })
  await expect(run).rejects.toThrow('No connection')
  const before = started.length
  await turn()
  await turn()
  expect(started).toHaveLength(before)
})
