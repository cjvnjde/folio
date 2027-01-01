import { beforeEach, expect, it, vi } from 'vitest'
import { claimChanges, reportOutcome, type ChangesClaim, type ChangesSaved, type Thread } from '../../api'
import { RecentEditors } from '../../editor/recent'
import { left } from '../../lib/left'
import type { Request } from './ask'
import { takeChanges, tellOutcome } from './takeChanges'
import { note, workspace } from '../testing'

vi.mock('../../api', async (original) => ({
  ...(await original<typeof import('../../api')>()),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
  getCommentActivity: vi.fn(async () => ({})),
  getRuns: vi.fn(async () => []),
  claimChanges: vi.fn(),
  reportOutcome: vi.fn(async () => ({})),
}))
beforeEach(() => void vi.mocked(reportOutcome).mockClear())

const answer = {
  done: true,
  edits: [{ from: 0, to: 5, expected: 'hello', replacement: 'hello, hello' }],
  actions: [{ kind: 'create_note' as const, path: 'New.md', text: '' }],
}
const once = { text: 'hello, hello world', files: ['New.md'] }

/**
 * The server with a note and the changes of one answer. It gives them to the first who asks, or
 * makes them itself (internal/ai/saving.go). All tabs change the same note, so that a change that
 * is made twice shows, and one that is lost as well.
 */
function server() {
  const vault = { text: 'hello world', files: [] as string[] }
  let taken = ''
  const give = async (by?: string): Promise<ChangesSaved> => {
    if (by && (!taken || taken === by)) {
      taken = by
      return { taken: true }
    }
    if (!taken) {
      taken = 'server'
      vault.text = vault.text.replace('hello', 'hello, hello')
      vault.files.push('New.md')
    }
    // The type leaves this one out, because it only lasts until the page tells what it made.
    return { outcome: taken === 'server' ? 'applied' : ('pending' as never) }
  }
  vi.mocked(claimChanges).mockReset()
  vi.mocked(claimChanges).mockImplementation((_id, { by }: ChangesClaim) => give(by))
  return { vault, give }
}

/** A tab that shows the note, with the answer to a message of its chat or to a comment. */
async function tab({ vault }: ReturnType<typeof server>, thread?: Thread) {
  const doc = note('hello world', { threads: thread ? [thread] : [] })
  const { book, vault: local, editor, options } = workspace(doc)
  Object.assign(options, { recent: new RecentEditors() })
  editor.getText = () => vault.text
  editor.apply.mockImplementation((_base, [{ from, to, replacement }]) => {
    vault.text = vault.text.slice(0, from) + replacement + vault.text.slice(to)
    return true
  })
  Object.assign(local, {
    read: async () => ({ ...doc, text: vault.text }),
    editNote: async (_id: string, change: (text: string) => string) => void (vault.text = change(vault.text)),
    create: async (path: string) => void vault.files.push(path),
  })
  const disconnect = book.connect()
  await book.open(doc.id)
  const controller = new AbortController()
  const request: Request = {
    id: 'run',
    key: doc.id,
    about: doc.id,
    doc,
    text: doc.text,
    question: 'Say it twice',
    thread,
    conversationId: thread ? undefined : 'chat',
    discussion: thread?.id ?? 'chat',
    signal: controller.signal,
    current: book.visiting(doc.id, thread ? undefined : doc.id),
  }
  return {
    book,
    local,
    request,
    take: (result: Parameters<typeof takeChanges>[2] = answer) =>
      takeChanges(book, request, result, () => {}),
    /** The owner opens another note. */
    async leave() {
      local.doc = note('other', { id: 'other', path: 'Other.md' })
      await book.open('other')
    },
    close() {
      disconnect()
      controller.abort(left)
    },
  }
}

type Scene = { server: ReturnType<typeof server>; tab: Awaited<ReturnType<typeof tab>> }
it.each<[string, 'page' | 'server', (scene: Scene) => unknown]>([
  ['the note stays open', 'page', () => {}],
  ['the note was left before', 'server', ({ tab }) => tab.leave()],
  [
    'the note was left before, but the chat stays',
    'page',
    ({ tab }) => {
      tab.book.chat = 'page'
      return tab.leave()
    },
  ],
  [
    'the note is left while the server gives them to the page',
    'page',
    ({ server, tab }) =>
      vi.mocked(claimChanges).mockImplementationOnce(async (_id, { by }) => {
        const saved = await server.give(by)
        await tab.leave()
        return saved
      }),
  ],
  [
    'the note is left while the page makes them',
    'page',
    ({ tab }) => tab.local.sync.mockImplementationOnce(() => tab.leave()),
  ],
  [
    'the server gave them to the page, but its answer got lost',
    'page',
    ({ server }) =>
      vi.mocked(claimChanges).mockImplementationOnce(async (_id, { by }) => {
        await server.give(by)
        throw new TypeError('Offline.')
      }),
  ],
  ['another tab has them', 'server', async ({ server }) => (await tab(server)).take()],
  ['the server has made them already', 'server', ({ server }) => server.give()],
])('makes the changes of an answer once when %s', async (_when, by, happens) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const all = server()
  const page = await tab(all)
  await happens({ server: all, tab: page })
  const taking = page.take()
  await vi.advanceTimersByTimeAsync(1000)
  vi.useRealTimers()
  expect((await taking).by).toBe(by)
  expect(all.vault).toEqual(once)
})

it('gives them to one of two tabs that ask at the same time', async () => {
  const all = server()
  const tabs = [await tab(all), await tab(all)]
  const taken = await Promise.all(tabs.map((page) => page.take()))
  expect(taken.map(({ by }) => by)).toEqual(['page', 'server'])
  expect(all.vault).toEqual(once)
})

it('leaves them to the server when the page is closed before it could take them', async () => {
  const all = server()
  const page = await tab(all)
  vi.mocked(claimChanges).mockRejectedValue(new TypeError('Offline.'))
  const taking = page.take()
  page.close()
  await expect(taking).rejects.toBe(left)
  expect(all.vault).toEqual({ text: 'hello world', files: [] })
  // Nobody has taken them for a while.
  await all.give()
  expect(all.vault).toEqual(once)
})

it('tells the server what became of the changes that the page took, and of no others', async () => {
  const all = server()
  const [page, other] = [await tab(all), await tab(all)]
  const taken = await page.take()
  expect(reportOutcome).not.toHaveBeenCalled()
  await tellOutcome(page.book, page.request, taken)
  await tellOutcome(other.book, other.request, await other.take())
  expect(vi.mocked(reportOutcome).mock.calls.map(([id, outcome]) => [id, outcome])).toEqual([
    ['run', 'applied'],
  ])
})

it('takes the answer to a comment also when it changes nothing, but not one of a chat', async () => {
  const all = server()
  const nothing = { done: true, reply: 'Fine as it is.' }
  const inChat = await tab(all)
  expect(await inChat.take(nothing)).toEqual({})
  expect(claimChanges).not.toHaveBeenCalled()

  const words = { from: 0, to: 5, quote: 'hello', visible: 'hello', prefix: '', suffix: ' world' }
  const about = { documentId: 'page', baseRevision: 1, updatedAt: '', messages: [] }
  const comment = await tab(all, { id: 'thread', status: 'open', ...words, ...about })
  const taken = await comment.take(nothing)
  expect(taken).toEqual({ by: 'page', applied: undefined })
  await tellOutcome(comment.book, comment.request, taken)
  expect(vi.mocked(reportOutcome).mock.lastCall!.slice(0, 2)).toEqual(['run', 'applied'])
})
