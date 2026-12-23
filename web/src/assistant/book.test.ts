import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import { compactChat, type ChatMessage } from '../api'
import { Book } from './book'
import { note, workspace } from './testing'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getConversations: vi.fn(async () => []),
  compactChat: vi.fn(),
}))

it('keeps unposted comments separate for repeated passages and resumes the right draft', () => {
  const { book, doc } = workspace(note('one one'))
  const first = { from: 0, to: 3, quote: 'one' }
  const second = { from: 4, to: 7, quote: 'one' }
  book.input(doc.id, book.newThread(doc, first), 'first draft')
  const later = book.newThread(doc, second)
  book.input(doc.id, later, 'second draft')
  const earlier = book.newThread(doc, first)
  expect(book.get(doc.id).drafts.inputs[earlier].text).toBe('first draft')
  book.discard(doc.id, earlier)
  expect(book.get(doc.id).drafts.inputs[later].text).toBe('second draft')
})

it('keeps the unsent prompt and its passages when another chat is opened', () => {
  const { book } = workspace()
  const prompt = {
    model: 'other',
    text: 'Shorten @selection:1',
    passages: [{ id: 1, from: 0, to: 3, quote: 'one' }],
  }
  book.prompt('page', prompt)
  book.selectChat('page', 'earlier')
  expect(book.get('page').conversationId).toBe('earlier')
  expect(book.get('page').drafts.prompt).toEqual(prompt)
  book.selectChat('page')
  expect(book.get('page').conversationId).not.toBe('earlier')
  expect(book.get('page').drafts.prompt).toEqual(prompt)
})

it('adds what is typed while the stored drafts load to those drafts', async () => {
  const session = { trusted: true, ownerId: 'owner', vaultId: 'slow drafts' }
  const { book, doc } = workspace(note('one two'), [], session)
  const stored = new Book({ ...book.props })
  await stored.open(doc.id)
  stored.prompt(doc.id, { text: 'Compare the two', model: 'fast' })
  const first = stored.newThread(doc, { from: 0, to: 3, quote: 'one' })
  stored.input(doc.id, first, 'Which one?')

  const opened = book.open(doc.id)
  book.prompt(doc.id, { text: 'and' })
  const second = book.newThread(doc, { from: 4, to: 7, quote: 'two' })
  book.input(doc.id, second, 'Why two?')
  await opened
  const { drafts } = book.get(doc.id)
  expect(drafts.prompt).toMatchObject({ text: 'Compare the two\nand', model: 'fast' })
  expect(drafts.inputs).toEqual({ [first]: { text: 'Which one?' }, [second]: { text: 'Why two?' } })
  expect(drafts.comments.map((t) => t.id)).toEqual([first, second])

  // A later visit finds all of it.
  const later = new Book({ ...book.props })
  await later.open(doc.id)
  expect(later.get(doc.id).drafts).toEqual(drafts)
})

describe('compacting a chat', () => {
  const said = (id: string): ChatMessage => ({ id, author: 'ai', text: id, at: '' })
  function chat() {
    const { book } = workspace()
    book.set('page', {
      conversationId: 'c',
      conversations: [
        { id: 'c', messages: [said('first'), said('last')] },
        { id: 'other', messages: [said('last')] },
      ],
    })
    book.prompt('page', { text: 'Not sent yet', model: 'other' })
    return book
  }
  const summaries = (book: Book) =>
    book.get('page').conversations.flatMap(({ messages }) => messages.map((m) => m.summary))

  it('keeps all messages and the unsent prompt, and marks the last one with the summary', async () => {
    const book = chat()
    vi.mocked(compactChat).mockResolvedValueOnce({ messageId: 'last', summary: 'In short' })
    const done = book.compact('page')
    expect(book.get('page').pending).toMatchObject({ ai: true, progress: 'Summarizing the chat…' })
    await done
    expect(vi.mocked(compactChat).mock.lastCall!.slice(0, 3)).toEqual(['page', 'c', 'other'])
    expect(summaries(book)).toEqual([undefined, 'In short', undefined])
    expect(book.get('page').drafts.prompt.text).toBe('Not sent yet')
    expect(book.get('page').pending).toBeUndefined()

    // Nothing new was said since.
    await book.compact('page')
    expect(compactChat).toHaveBeenCalledTimes(1)
  })

  it('says what went wrong and leaves the chat as it is', async () => {
    const book = chat()
    vi.mocked(compactChat).mockRejectedValueOnce(new Error('No answer.'))
    await book.compact('page')
    expect(book.get('page').errors.page).toBe('No answer.')
    expect(summaries(book)).toEqual([undefined, undefined, undefined])
    expect(book.get('page').pending).toBeUndefined()
  })
})
