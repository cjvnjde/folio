// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { Session } from '../session/session'
import { render } from '../ui/testing'
import '../ui/testingDom'
import { notify } from '../ui/Toasts'
import App from './App'

const vault = vi.hoisted(() => {
  const note = { id: '00000000-0000-4000-8000-000000000001', path: 'Plan.md', kind: 'note', revision: 1 }
  return {
    ai: { configured: true },
    entries: [note],
    doc: { ...note, text: '', threads: [] },
    loading: false,
    online: true,
    status: 'Synced',
    open: async () => true,
    lookWith: () => () => {},
    watch: () => () => {},
  }
})
vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getChats: async () => ({ chats: [] }),
}))
vi.mock('../sync/useVault', () => ({ useVault: () => vault }))
// A chat that was stored in a way that can't be drawn.
vi.mock('../assistant/Assistant', () => ({
  default() {
    throw new Error('No such kind of message')
  },
}))
// The parts around the page have tests of their own.
vi.mock('../assistant/run/canvas', () => ({ lookAtCanvas: () => {} }))
vi.mock('../history/Versions', () => ({ Versions: () => null }))
vi.mock('../navigation/Navigation', () => ({ default: () => null }))
vi.mock('../settings/Settings', () => ({ Settings: () => null }))
vi.mock('../settings/useGitStatus', () => ({ gitStuck: '', useGitStatus: () => ({}) }))
vi.mock('../tasks/TaskList', () => ({ TaskList: () => null }))
vi.mock('../tasks/useTasks', () => ({ useTasks: () => ({ list: [] }) }))
vi.mock('../voice/VoicePill', () => ({ VoicePill: () => null }))
vi.mock('./NotePage', () => ({ NotePage: () => <article>The note</article> }))
vi.mock('./serviceWorker', () => ({ useDeployedRelease: () => false }))
vi.mock('./useVoiceNotes', () => ({ useVoiceNotes: () => ({}) }))
vi.mock('../ui/Toasts', () => ({ notify: vi.fn(), Toasts: () => null }))

it('keeps the note when the assistant cannot be drawn', async () => {
  // React reports the error that the page survives.
  const reported = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => reported.mockRestore())
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  onTestFinished(() => void vi.unstubAllGlobals())
  const session = { vaultId: 'v', ownerId: 'o', deviceId: 'd', vaultName: 'Notes', theme: 'light' } as Session
  const { host } = await act(async () =>
    render(<App session={session} signIn={() => {}} signOut={() => {}} />),
  )
  expect(host.querySelector('.document-area article')?.textContent).toBe('The note')
  expect(host.querySelector('.topbar .file-title')?.textContent).toBe('Plan')
  // No panel of the assistant is open, so a notice tells of it.
  expect(host.querySelector('[role="alert"]')).toBeNull()
  expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^The assistant can’t be shown\./))
})
