// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, getGitStatus, syncGit, type GitStatus } from '../api'
import { render } from '../ui/testingDom'
import { GitSettings } from './GitSettings'
import { gitStuck, useGitStatus } from './useGitStatus'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getGitStatus: vi.fn(),
  syncGit: vi.fn(),
}))

const local: GitStatus = {
  mode: 'local',
  branch: 'main',
  remote: '',
  remoteBranch: '',
  busy: false,
  pending: false,
  lastCheckpoint: '2026-01-02T10:00:00Z',
  head: 'a',
  lastSuccess: '',
  error: '',
  errorSince: '',
  needsConfirm: false,
  preview: [],
  leftOut: [],
  commits: [],
}
const backup: GitStatus = {
  ...local,
  mode: 'backup',
  remote: 'https://github.com/you/notes.git',
  remoteBranch: 'main',
}
const waiting = { ...backup, needsConfirm: true, preview: ['.workspace/manifest.json', 'A.md', 'Old.md'] }

function Page({ shown }: { shown: boolean }) {
  const git = useGitStatus(shown)
  return (
    <>
      {git.stuck && <output>{gitStuck}</output>}
      {shown && git.status && <GitSettings {...git} status={git.status} />}
    </>
  )
}

const server = (status: GitStatus) => vi.mocked(getGitStatus).mockResolvedValue(status)
const open = async (status: GitStatus) => {
  server(status)
  return render(<Page shown />)
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-01-02T12:00:00Z') })
})
afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

it('says nothing about a remote when there is none', async () => {
  const { host, button } = await open(local)
  expect(host.textContent).toContain('Last record')
  expect(host.querySelector('time')?.textContent).toMatch(/^today at /)
  expect(host.textContent).not.toMatch(/repository \w+ \w+ ·|sync|push/i)
  vi.mocked(syncGit).mockResolvedValue({ ...local, lastCheckpoint: '2026-01-02T12:00:00Z' })
  await act(async () => button('Record now').click())
  expect(syncGit).toHaveBeenCalledExactlyOnceWith(false)
  expect(host.querySelector('time')?.dateTime).toBe('2026-01-02T12:00:00Z')
})

it('shows where the first push goes and what it sends, and asks again when that changed', async () => {
  const { host, button } = await open(waiting)
  expect(host.textContent).toContain('github.com/you/notes · main')
  expect(host.querySelector('pre')?.textContent).toBe('A.md\nOld.md\n.workspace/manifest.json')
  expect(syncGit).not.toHaveBeenCalled()

  vi.mocked(syncGit).mockResolvedValueOnce({ ...waiting, preview: ['A.md', 'New.md'] })
  await act(async () => button('Allow the first push').click())
  expect(host.querySelector('pre')?.textContent).toBe('A.md\nNew.md')
  expect(host.querySelector('small[role=alert]')?.textContent).toContain('Look at the list again')

  vi.mocked(syncGit).mockResolvedValueOnce({ ...backup, lastSuccess: '2026-01-02T12:00:00Z' })
  await act(async () => button('Allow the first push').click())
  expect(vi.mocked(syncGit).mock.calls).toEqual([[true], [true]])
  expect(host.querySelector('pre')).toBeNull()
  expect(button('Sync now')).toBeTruthy()
})

it('lists what is left out, only if there is something', async () => {
  const { host, button } = await open(local)
  expect(host.textContent).not.toContain('Left out')
  vi.mocked(syncGit).mockResolvedValue({ ...local, leftOut: ['Logs/server.key', 'Secrets/'] })
  await act(async () => button('Record now').click())
  expect(host.querySelector('[aria-label="Left out"]')?.textContent).toBe('Logs/server.key\nSecrets/')
})

it('completes the list for the first push before it shows it', async () => {
  vi.mocked(syncGit).mockResolvedValue({ ...waiting, preview: ['A.md', 'Just written.md'] })
  const { host } = await open({ ...waiting, pending: true })
  expect(syncGit).toHaveBeenCalledExactlyOnceWith(false)
  expect(host.querySelector('pre')?.textContent).toContain('Just written.md')
})

it('shows why a sync failed', async () => {
  const { host, button } = await open(backup)
  vi.mocked(syncGit).mockRejectedValue(new ApiError('See Git status.', 409))
  server({ ...backup, error: 'Git remote unavailable', errorSince: '2026-01-02T12:00:00Z' })
  await act(async () => button('Sync now').click())
  expect(host.querySelector('p[role=alert]')?.textContent).toMatch(
    /^Git remote unavailable\.Since .+ still save\.$/,
  )
  expect(host.querySelector('small[role=alert]')).toBeNull()
})

it('follows a long sync', async () => {
  const { button } = await open({ ...backup, busy: true })
  expect(button('Syncing…').disabled).toBe(true)
  server(backup)
  await act(() => vi.advanceTimersByTimeAsync(2000))
  expect(button('Sync now').disabled).toBe(false)
})

it('is noticeable outside of the settings only when the owner is needed', async () => {
  const failing = { ...backup, error: 'Git remote unavailable', errorSince: '2026-01-02T11:55:00Z' }
  server(failing)
  const { host } = await render(<Page shown={false} />)
  expect(host.textContent).toBe('')
  await act(() => vi.advanceTimersByTimeAsync(45 * 60_000))
  expect(host.textContent).toBe('')
  // Offline, the last state counts.
  vi.mocked(getGitStatus).mockRejectedValueOnce(new TypeError('offline'))
  await act(() => vi.advanceTimersByTimeAsync(30 * 60_000))
  expect(host.textContent).toBe(gitStuck)
  server(backup)
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(host.textContent).toBe(gitStuck)
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(host.textContent).toBe('')
  server(waiting)
  await act(() => vi.advanceTimersByTimeAsync(15 * 60_000))
  expect(host.textContent).toBe(gitStuck)
})
