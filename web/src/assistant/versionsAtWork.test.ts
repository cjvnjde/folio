import { beforeEach, expect, it, vi } from 'vitest'
import { dropNext, getConversations, getRuns, keepNext, type ChatMessage, type RunEvent } from '../api'
import { left } from '../lib/left'
import { run, RunError } from './run/run'
import { chatPending, problem, shownChat, waiting } from './state/pageState'
import { workspace } from './testing'

// Several versions of one chat can be at work at once, and the owner goes on in any of them.

vi.mock('./run/run', async (original) => ({
  ...(await original<typeof import('./run/run')>()),
  run: vi.fn(),
  follow: vi.fn(),
}))
vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
  getCommentActivity: vi.fn(async () => ({})),
  getRuns: vi.fn(async () => []),
  claimChanges: vi.fn(async () => ({ taken: true })),
  reportOutcome: vi.fn(async () => ({})),
  keepNext: vi.fn(async () => {}),
  dropNext: vi.fn(async () => {}),
}))
beforeEach(() => {
  for (const mock of [run, keepNext, dropNext]) vi.mocked(mock).mockReset()
  vi.mocked(getRuns).mockReset().mockResolvedValue([])
})

const at = '2026-12-26T10:00:00Z'
const said = (id: string, author: 'user' | 'ai', text: string): ChatMessage => ({
  id: `${id}-${author}`,
  author,
  text,
  at,
})

/** A chat of two questions, whose next ones are answered by hand, by their text. */
async function chat() {
  const all = workspace()
  const { book, doc } = all
  const { id } = doc
  const messages = [
    said('1', 'user', 'One'),
    said('1', 'ai', 'One!'),
    said('2', 'user', 'Two'),
    said('2', 'ai', 'Two!'),
  ]
  vi.mocked(getConversations).mockResolvedValue([{ id: 'c', messages }])
  const runs = new Map<string, { answer: (event?: RunEvent) => void; fail: (error: Error) => void }>()
  vi.mocked(run).mockImplementation(({ prompt }, signal, watch) => {
    watch!.started!()
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason as Error))
      runs.set(prompt, { answer: resolve, fail: reject })
    })
  })
  await book.open(id)
  const page = () => book.get(id)
  const isSent = (text: string) => vi.waitFor(() => expect(runs.has(text)).toBe(true))
  return {
    ...all,
    id,
    page,
    runs,
    messages,
    isSent,
    /** What shows, with the place of the last question among its versions. */
    shows: () => shownChat(page()).messages.map(({ text }) => text),
    at: (question: string) => {
      const { messages, versions } = shownChat(page())
      const known = versions.get(messages.find(({ text }) => text === question)!.id)
      return known && `${known.at + 1} of ${known.ends.length}`
    },
    edit: async (text: string) => {
      void book.again(id, messages[2], { text }, '1-ai')
      await isSent(text)
    },
    write: (text: string) => {
      book.prompt(id, { text })
      void book.send(id)
    },
    answer: async (text: string, reply = `${text}!`) => {
      runs.get(text)!.answer({ done: true, reply })
      await vi.waitFor(() => expect(page().running.some(({ user }) => user.text === text)).toBe(false))
    },
    after: (text: string) => vi.mocked(run).mock.calls.find(([{ prompt }]) => prompt === text)![0].after,
  }
}

it('shows an edited message as a version at once, and answers it while another version goes on', async () => {
  const { book, id, shows, at, edit, write, isSent, answer, after, page } = await chat()
  await edit('Zwei')
  expect(shows()).toEqual(['One', 'One!', 'Zwei'])
  expect(at('Zwei')).toBe('2 of 2')

  // Back in the first version, a message goes out without waiting.
  book.showVersion(id, 'c', '2-user')
  expect(shows()).toEqual(['One', 'One!', 'Two', 'Two!'])
  expect(at('Two')).toBe('1 of 2')
  expect(chatPending(page())).toBeUndefined()
  write('Three')
  await isSent('Three')
  expect(after('Three')).toBe('2')
  expect(shows()).toEqual(['One', 'One!', 'Two', 'Two!', 'Three'])
  expect(page().running).toHaveLength(2)

  // The answers come in any order, and the version that shows stays.
  await answer('Three')
  await answer('Zwei')
  expect(shows()).toEqual(['One', 'One!', 'Two', 'Two!', 'Three', 'Three!'])
  expect(page().unread).toHaveLength(2)
  book.read(id)
  expect(page().unread).toHaveLength(1)
  book.showVersion(id, 'c', page().unread[0].question)
  expect(shows()).toEqual(['One', 'One!', 'Zwei', 'Zwei!'])
})

it('can have several changed versions of a message at work', async () => {
  const { edit, at, answer, shows } = await chat()
  await edit('Zwei')
  await edit('Dos')
  expect(at('Dos')).toBe('3 of 3')
  await answer('Dos')
  await answer('Zwei')
  expect(shows()).toEqual(['One', 'One!', 'Dos', 'Dos!'])
  expect(at('Dos')).toBe('3 of 3')
})

it('sends what waits after the answer of its own version', async () => {
  const { book, id, edit, write, answer, isSent, after, page, shows, runs } = await chat()
  await edit('Zwei')
  const version = page().running[0].user.id
  write('Drei')
  expect(waiting(page())).toMatchObject([{ text: 'Drei' }])
  book.showVersion(id, 'c', '2-user')
  expect(waiting(page())).toEqual([])
  write('Three')
  await isSent('Three')
  await answer('Three')
  expect(runs.has('Drei')).toBe(false)
  await answer('Zwei')
  await isSent('Drei')
  // The server takes the newest answer by itself.
  expect(after('Drei')).toBeUndefined()
  expect(shows().at(-1)).toBe('Three!')
  book.showVersion(id, 'c', version)
  expect(shows()).toEqual(['One', 'One!', 'Zwei', 'Zwei!', 'Drei'])
})

it('keeps a version that failed, and only there says why', async () => {
  const { book, id, edit, shows, runs, page, write, isSent, after } = await chat()
  await edit('Zwei')
  runs.get('Zwei')!.fail(new RunError('The provider is busy.'))
  await vi.waitFor(() => expect(page().failed).toHaveLength(1))
  await vi.waitFor(() => expect(page().running).toEqual([]))
  expect(shows()).toEqual(['One', 'One!', 'Zwei'])
  expect(page().editing).toBeUndefined()
  // The next message takes it along, as another version.
  write('Please')
  await isSent('Zwei\n\nPlease')
  expect(after('Zwei\n\nPlease')).toBe('1')
  expect(shows()).toEqual(['One', 'One!', 'Zwei\n\nPlease'])
  expect(page().failed).toEqual([])
  book.showVersion(id, 'c', '2-user')
  expect(shows()).toEqual(['One', 'One!', 'Two', 'Two!'])
  expect(problem(page()).error).toBeFalsy()
})

it('stops only the version that shows, and gives its text back to where it was changed', async () => {
  const { book, id, edit, write, isSent, page, shows } = await chat()
  await edit('Zwei')
  book.showVersion(id, 'c', '2-user')
  write('Three')
  await isSent('Three')
  book.showVersion(id, 'c', page().running[0].user.id)
  chatPending(page())!.controller.abort()
  await vi.waitFor(() => expect(page().running.map(({ user }) => user.text)).toEqual(['Three']))
  expect(page().editing).toEqual({ id: '2-user', text: 'Zwei', passages: undefined })
  expect(shows()).toEqual(['One', 'One!', 'Two', 'Two!', 'Three'])
})

it('makes the changes of several answers one after the other', async () => {
  const { book } = await chat()
  const order: string[] = []
  const { signal } = new AbortController()
  let finish = () => {}
  const first = book.inTurn(signal, async () => {
    order.push('first')
    await new Promise<void>((resolve) => (finish = resolve))
    order.push('first is done')
  })
  const leaving = new AbortController()
  const second = book.inTurn(leaving.signal, async () => void order.push('second'))
  const third = book.inTurn(signal, async () => void order.push('third'))
  await vi.waitFor(() => expect(order).toEqual(['first']))
  leaving.abort(left)
  await expect(second).rejects.toBe(left)
  finish()
  await Promise.all([first, third])
  expect(order).toEqual(['first', 'first is done', 'third'])
})
