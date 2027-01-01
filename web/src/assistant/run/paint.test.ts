import { beforeEach, expect, it, vi } from 'vitest'
import { claimChanges, reportOutcome, returnChanges, stopRun } from '../../api'
import type { EditorRef } from '../../editor/types'
import { left } from '../../lib/left'
import type { Vault } from '../../sync/types'
import { paint } from './paint'
import { run, RunError } from './run'

vi.mock('./run', async (original) => ({
  ...(await original<typeof import('./run')>()),
  run: vi.fn(),
}))
vi.mock('../../api', async (original) => ({
  ...(await original<typeof import('../../api')>()),
  claimChanges: vi.fn(async () => ({ taken: true })),
  reportOutcome: vi.fn(async () => ({})),
  returnChanges: vi.fn(async () => ({ outcome: 'applied' })),
  stopRun: vi.fn(async () => {}),
}))
beforeEach(() => vi.clearAllMocks())

const place = { format: 'Make it a square.', from: 3, to: 3, before: '\n\n' }
const sync = vi.fn(async () => {})
const ask = ({ signal } = new AbortController()) =>
  paint(
    {
      vault: { doc: { id: 'page', revision: 4 }, sync } as unknown as Vault,
      editor: { current: { getText: () => 'one' } } as unknown as EditorRef,
    },
    'A lake',
    place,
    signal,
  )

it('gives the picture to the page that shows the note', async () => {
  vi.mocked(run).mockResolvedValue({ done: true, reply: '![A lake](assets/A%20lake.png)' })
  expect(await ask()).toBe('![A lake](assets/A%20lake.png)')
  const [request] = vi.mocked(run).mock.lastCall!
  expect(request).toMatchObject({ documentId: 'page', baseRevision: 4, text: 'one', newPicture: place })
  expect(sync).toHaveBeenCalled()
  expect(vi.mocked(reportOutcome).mock.lastCall).toEqual([request.requestId, 'applied'])
})

it('leaves the note alone when the server has the picture there already', async () => {
  vi.mocked(run).mockResolvedValue({ done: true, reply: '![A lake](assets/A%20lake.png)' })
  vi.mocked(claimChanges).mockResolvedValueOnce({ outcome: 'applied' })
  expect(await ask()).toBeUndefined()
  vi.mocked(run).mockResolvedValue(undefined)
  expect(await ask()).toBeUndefined()
  expect(claimChanges).toHaveBeenCalledOnce()
  expect(reportOutcome).not.toHaveBeenCalled()
})

it('puts a failed one away, because the owner sees why', async () => {
  vi.mocked(run).mockRejectedValue(new RunError('No credit.'))
  await expect(ask()).rejects.toThrow('No credit.')
  expect(stopRun).toHaveBeenCalledOnce()
})

it('leaves the picture to the server when the note is left before the page can put it there', async () => {
  vi.mocked(run).mockResolvedValue({ done: true, reply: '![A lake](assets/A%20lake.png)' })
  const early = new AbortController()
  sync.mockImplementationOnce(async () => early.abort(left))
  await expect(ask(early)).rejects.toBe(left)
  expect(claimChanges).not.toHaveBeenCalled()

  const late = new AbortController()
  vi.mocked(claimChanges).mockImplementationOnce(async () => {
    late.abort(left)
    return { taken: true }
  })
  await expect(ask(late)).rejects.toBe(left)
  const [id, { by }] = vi.mocked(claimChanges).mock.lastCall!
  expect(vi.mocked(returnChanges).mock.lastCall).toEqual([id, by])
  expect(reportOutcome).not.toHaveBeenCalled()
})
