import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Job } from './renderer.worker'

// Workers that say what a test makes them say.
interface Jobs {
  kind: Job['kind']
  source: string
  answer: (data: object) => void
}
const jobs: Jobs[] = []
const terminate = vi.fn()
vi.stubGlobal(
  'Worker',
  class {
    onmessage?: (event: { data: object }) => void
    postMessage({ kind, source }: Job) {
      jobs.push({ kind, source, answer: (data) => this.onmessage?.({ data }) })
    }
    terminate = terminate
  },
)
vi.stubGlobal('window', globalThis)
const { compile, patience } = await import('./compile')

const start = (kind: Job['kind'], source: string) => {
  const result = compile(kind, source, new AbortController().signal, false)
  const settled = vi.fn()
  result.then(settled, (error: Error) => settled(error.message))
  return settled
}
const sources = () => jobs.map(({ source }) => source)

beforeEach(() => {
  vi.useFakeTimers()
  jobs.length = 0
  terminate.mockClear()
})
afterEach(() => vi.useRealTimers())

it('draws formulas and notes while a diagram takes long', async () => {
  start('mermaid', 'slow')
  const diagram = start('mermaid', 'next')
  const formula = start('math', 'x^2')
  await vi.advanceTimersByTimeAsync(0)
  expect(sources()).toEqual(['slow', 'x^2'])
  jobs[1].answer({ result: 'drawn' })
  await vi.advanceTimersByTimeAsync(0)
  expect(formula).toHaveBeenCalledWith('drawn')

  jobs[0].answer({ result: 'drawn' })
  await vi.advanceTimersByTimeAsync(0)
  expect(sources()).toEqual(['slow', 'x^2', 'next'])
  expect(diagram).not.toHaveBeenCalled()
  jobs[2].answer({ result: 'drawn' })
})

it('counts only the time of the block, not that of loading what draws it', async () => {
  const late = start('mermaid', 'late')
  await vi.advanceTimersByTimeAsync(patience * 4)
  jobs[0].answer({ started: true })
  await vi.advanceTimersByTimeAsync(patience - 1)
  expect(terminate).not.toHaveBeenCalled()
  jobs[0].answer({ result: 'drawn' })
  await vi.advanceTimersByTimeAsync(0)
  expect(late).toHaveBeenCalledWith('drawn')

  const stuck = start('mermaid', 'stuck')
  await vi.advanceTimersByTimeAsync(0)
  jobs[1].answer({ started: true })
  await vi.advanceTimersByTimeAsync(patience)
  expect(stuck).toHaveBeenCalledWith('Preview took too long')
  expect(terminate).toHaveBeenCalledOnce()
})
