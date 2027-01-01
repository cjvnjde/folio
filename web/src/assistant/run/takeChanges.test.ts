import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  claimChanges,
  reportOutcome,
  returnChanges,
  type ChangesClaim,
  type ChangesSaved,
  type Thread,
} from '../../api'
import { RecentEditors } from '../../editor/recent'
import { left } from '../../lib/left'
import { listPrivate } from '../../sync/storage'
import { session } from '../../sync/testing'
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
  returnChanges: vi.fn(),
  reportOutcome: vi.fn(async () => ({})),
}))
beforeEach(() => void vi.mocked(reportOutcome).mockReset().mockResolvedValue({ outcome: 'applied' }))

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
  const give = async (by?: string, begun?: boolean): Promise<ChangesSaved> => {
    if (by && (!taken || taken === by)) {
      taken = by
      return { taken: true }
    }
    if (!taken) {
      taken = 'server'
      // The same edit merges, and a file that is there is that of the page if it had begun.
      if (!begun || !vault.text.includes('hello, hello'))
        vault.text = vault.text.replace('hello', 'hello, hello')
      if (!begun || !vault.files.length) vault.files.push('New.md')
    }
    return { outcome: taken === 'server' ? 'applied' : 'pending' }
  }
  vi.mocked(claimChanges).mockReset()
  vi.mocked(claimChanges).mockImplementation((_id, { by }: ChangesClaim) => give(by))
  vi.mocked(returnChanges).mockReset()
  vi.mocked(returnChanges).mockImplementation(async (_id, by, begun) => {
    if (taken === by) taken = ''
    return give(undefined, begun)
  })
  return { vault, give }
}

/** A tab that shows the note, with the answer to a message of its chat or to a comment. */
async function tab({ vault }: ReturnType<typeof server>, thread?: Thread, owner?: object) {
  const doc = note('hello world', { threads: thread ? [thread] : [] })
  const { book, vault: local, editor, options } = workspace(doc, [doc], owner)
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
    editor,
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
    /** The owner stops the answer. */
    stop: () => controller.abort(),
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
  expect(taken).toMatchObject({ by: 'page', applied: undefined })
  await tellOutcome(comment.book, comment.request, taken)
  expect(vi.mocked(reportOutcome).mock.lastCall!.slice(0, 2)).toEqual(['run', 'applied'])
})

describe('a page that is closed', () => {
  const browser = (trusted: boolean) => ({ ...session(crypto.randomUUID()), trusted })
  const owed = (owner: ReturnType<typeof browser>) => listPrivate(owner, 'owed:')
  type Page = Awaited<ReturnType<typeof tab>>

  // When the page is closed, and what it has made by then.
  const moments: [string, (page: Page, close: () => void) => void, string][] = [
    [
      'while it takes the changes',
      (_page, close) => {
        const take = vi.mocked(claimChanges).getMockImplementation()!
        vi.mocked(claimChanges).mockImplementationOnce(async (...request) => {
          const saved = await take(...request)
          close()
          return saved
        })
      },
      'hello world',
    ],
    [
      'before the first change',
      ({ local }, close) => void local.sync.mockImplementationOnce(async () => close()),
      'hello world',
    ],
    [
      'after the first change',
      ({ editor }, close) => {
        const apply = editor.apply.getMockImplementation()!
        editor.apply.mockImplementationOnce((...change) => {
          const fits = apply(...change)
          close()
          return fits
        })
      },
      once.text,
    ],
  ]

  it.each(moments)('leaves them to the server %s', async (_when, closes) => {
    for (const trusted of [true, false]) {
      const all = server()
      const owner = browser(trusted)
      const page = await tab(all, undefined, owner)
      closes(page, page.book.debts.close)
      await expect(page.take()).rejects.toBe(left)
      expect(all.vault).toEqual(once)
      if (trusted) expect(await owed(owner)).toEqual([])
      expect(reportOutcome).not.toHaveBeenCalled()
    }
  })

  it.each(moments)('leaves them to the next one %s without a connection', async (_when, closes, made) => {
    const all = server()
    const owner = browser(true)
    const page = await tab(all, undefined, owner)
    const online = vi.mocked(returnChanges).getMockImplementation()!
    vi.mocked(returnChanges).mockRejectedValue(new TypeError('Offline.'))
    closes(page, page.book.debts.close)
    await expect(page.take()).rejects.toBe(left)
    expect(all.vault).toEqual({ text: made, files: [] })
    vi.mocked(returnChanges).mockImplementation(online)
    const next = await tab(all, undefined, owner)
    await next.book.debts.settle()
    // What the closed page stored has to be there before the server looks for it.
    const [synced] = next.local.sync.mock.invocationCallOrder
    const [, , begun] = vi.mocked(returnChanges).mock.lastCall!
    if (begun) expect(synced).toBeLessThan(vi.mocked(returnChanges).mock.invocationCallOrder.at(-1)!)
    expect(!!begun).toBe(made !== 'hello world')
    await next.book.debts.settle()
    expect(all.vault).toEqual(once)
    expect(await owed(owner)).toEqual([])
  })

  it('has no time to wait for anything', async () => {
    const all = server()
    const calls = () => vi.mocked(returnChanges).mock.calls.map(([id, , begun]) => [id, begun])
    for (const trusted of [true, false]) {
      vi.mocked(returnChanges).mockClear()
      const { book, request } = await tab(all, undefined, browser(trusted))
      const debt = await book.debts.owe(request)
      book.debts.close()
      expect(calls()).toEqual([['run', undefined]])
      await expect(debt.begin()).rejects.toBe(left)
      const late = await book.debts.owe({ ...request, id: 'late' })
      await late.begin()
      book.debts.close()
      // What a trusted browser has stored by then comes with the next page.
      expect(calls().slice(1)).toEqual(
        trusted
          ? [['run', undefined]]
          : [
              ['run', undefined],
              ['late', true],
            ],
      )
    }
  })

  it('is not taken for one that is still at work', async () => {
    const all = server()
    const owner = browser(true)
    const [page, other] = [await tab(all, undefined, owner), await tab(all, undefined, owner)]
    page.local.sync.mockImplementationOnce(() => other.book.debts.settle())
    const taken = await page.take()
    await other.book.debts.settle()
    expect(taken.by).toBe('page')
    expect(returnChanges).not.toHaveBeenCalled()
    await tellOutcome(page.book, page.request, taken)
    await other.book.debts.settle()
    expect(returnChanges).not.toHaveBeenCalled()
    expect(all.vault).toEqual(once)
  })

  it('leaves it to the next one to tell what became of them', async () => {
    const all = server()
    const owner = browser(true)
    const page = await tab(all, undefined, owner)
    vi.mocked(reportOutcome).mockRejectedValueOnce(new TypeError('Offline.'))
    await tellOutcome(page.book, page.request, await page.take())
    // It is told later, so there is nothing for the owner to know.
    expect(page.book.get('page').errors).toEqual({})
    expect(await owed(owner)).toMatchObject([{ id: 'run', begun: true, outcome: 'applied' }])
    const next = await tab(all, undefined, owner)
    await next.book.debts.settle()
    expect(vi.mocked(reportOutcome).mock.calls.map(([, outcome]) => outcome)).toEqual(['applied', 'applied'])
    expect(returnChanges).not.toHaveBeenCalled()
    expect(await owed(owner)).toEqual([])
  })

  it('shows the owner later why something could not be made', async () => {
    const all = server()
    const owner = browser(true)
    const page = await tab(all, undefined, owner)
    vi.mocked(returnChanges).mockRejectedValue(new TypeError('Offline.'))
    page.local.sync.mockImplementationOnce(async () => page.book.debts.close())
    await expect(page.take()).rejects.toBe(left)
    vi.mocked(returnChanges).mockResolvedValue({ outcome: 'skipped', error: 'Page.md changed.' })
    const next = await tab(all, undefined, owner)
    await next.book.debts.settle()
    expect(next.book.get('page').errors).toEqual({ chat: 'Page.md changed.' })
  })

  it('owes nothing more once the server has an outcome', async () => {
    const all = server()
    const owner = browser(true)
    const page = await tab(all, undefined, owner)
    const taken = await page.take()
    vi.mocked(reportOutcome).mockRejectedValueOnce(new ApiError('No matching proposed edit.', 409))
    await tellOutcome(page.book, page.request, taken)
    expect(page.book.get('page').errors).toEqual({})
    expect(await owed(owner)).toEqual([])
  })
})

it('drops the changes that the owner stops while the page takes them', async () => {
  const all = server()
  const owner = { ...session(crypto.randomUUID()), trusted: true }
  const page = await tab(all, undefined, owner)
  vi.mocked(claimChanges).mockImplementation(async (_id, { by }) => {
    await all.give(by)
    page.stop()
    throw new TypeError('Offline.')
  })
  await expect(page.take()).rejects.toThrow()
  expect(vi.mocked(reportOutcome).mock.lastCall!.slice(0, 2)).toEqual(['run', 'skipped'])
  await page.book.debts.settle()
  expect(returnChanges).not.toHaveBeenCalled()
  expect(all.vault).toEqual({ text: 'hello world', files: [] })
})
