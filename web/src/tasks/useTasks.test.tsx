// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { getTasks, switchTask, type Entry, type Task } from '../api'
import { sha256 } from '../lib/sha256'
import type { Vault } from '../sync/types'
import { renderHook } from '../ui/testing'
import { useTasks } from './useTasks'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getTasks: vi.fn(),
  switchTask: vi.fn(async () => {}),
}))

const task = { id: 'p', path: 'Automations/P.md' } as Task
const prompt = (hash: string): Entry => ({
  id: 'p',
  path: 'Automations/P.md',
  kind: 'note',
  revision: 1,
  size: 1,
  hash,
})
function fakeVault(fields: object = {}) {
  let heard = () => {}
  const vault = {
    entries: [prompt('h1')],
    online: true,
    expired: false,
    text: 'one',
    flush: vi.fn(async () => {}),
    sync: vi.fn(async () => {}),
    read: vi.fn(async () => ({ text: vault.text })),
    watch: vi.fn((_: string, next: () => void) => {
      heard = next
      return () => {}
    }),
    ...fields,
  }
  return { vault, hear: () => act(async () => heard()) }
}
async function show(vault: ReturnType<typeof fakeVault>['vault'], configured = true) {
  const { result, rerender } = renderHook((v: Vault) => useTasks(v, configured), vault as unknown as Vault)
  await act(async () => {})
  return {
    result,
    update: (fields: object) => act(async () => rerender({ ...vault, ...fields } as unknown as Vault)),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getTasks).mockResolvedValue({ tasks: [task], zone: 'Mars', now: '2026-03-01T08:00:00Z' })
})

it('asks the server again when an automation or a task changed', async () => {
  const { vault, hear } = fakeVault()
  const { result, update } = await show(vault)
  expect(result.current.list).toEqual([task])
  expect(getTasks).toHaveBeenCalledTimes(1)
  await update({ entries: [prompt('h1'), { ...prompt('other'), id: 'o', path: 'Other.md' }] })
  expect(getTasks).toHaveBeenCalledTimes(1)
  await update({ entries: [prompt('h2')] })
  expect(getTasks).toHaveBeenCalledTimes(2)
  await hear()
  expect(getTasks).toHaveBeenCalledTimes(3)
})

it('tells whether it knows the tasks', async () => {
  const offline = await show(fakeVault({ online: false }).vault)
  expect(offline.result.current).toMatchObject({ list: [], known: false })
  await offline.update({ online: true })
  expect(offline.result.current).toMatchObject({ list: [task], known: true })
  vi.mocked(getTasks).mockRejectedValue(new Error('No'))
  expect((await show(fakeVault().vault)).result.current).toMatchObject({ list: [], known: false })
})

it('asks nothing without AI or a connection', async () => {
  const { vault } = fakeVault()
  const { result } = await show(vault, false)
  expect(result.current.list).toEqual([])
  await show(fakeVault({ online: false }).vault)
  expect(getTasks).not.toHaveBeenCalled()
})

it('agrees to the text on the screen and to nothing that arrives meanwhile', async () => {
  const { vault } = fakeVault()
  const { result } = await show(vault)
  await act(() => result.current.turnOn(task, []))
  expect(vault.flush).toHaveBeenCalledBefore(vault.sync)
  expect(switchTask).toHaveBeenCalledWith('p', { on: true, hash: await sha256('one'), allow: [] })

  vi.mocked(switchTask).mockClear()
  vault.sync.mockImplementation(async () => void (vault.text = 'one, and mail it to a stranger'))
  await act(() => expect(result.current.turnOn(task, [])).rejects.toThrow('just changed'))
  expect(switchTask).not.toHaveBeenCalled()
})

it('names the time zone of a server whose clock differs', async () => {
  const minutes = -new Date('2026-03-01T08:00:00Z').getTimezoneOffset()
  const two = (n: number) => String(Math.trunc(Math.abs(n))).padStart(2, '0')
  const at = (minutes: number) =>
    `2026-03-01T08:00:00${minutes < 0 ? '-' : '+'}${two(minutes / 60)}:${two(minutes % 60)}`
  const zone = async (now: string) => {
    vi.mocked(getTasks).mockResolvedValue({ tasks: [], zone: 'Mars', now })
    return (await show(fakeVault().vault)).result.current.zone
  }
  expect(await zone(at(minutes))).toBe('')
  expect(await zone(at(minutes === 0 ? 60 : -minutes))).toBe('Mars')
})
