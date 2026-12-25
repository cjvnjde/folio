import 'fake-indexeddb/auto'
import { expect, it, vi } from 'vitest'
import { getConversations, getEdits } from '../api'
import { Book } from './book'
import { note, workspace } from './testing'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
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

it('finds what answers changed again, and keeps what it knows already', async () => {
  const { book, doc } = workspace()
  const edit = { from: 0, to: 5, expected: 'hello', replacement: 'Hello' }
  vi.mocked(getEdits).mockImplementationOnce(async () => {
    book.addEdits(doc.id, 'new', [edit])
    return { old: [edit] }
  })
  await book.open(doc.id)
  expect(book.get(doc.id).edits).toEqual({ old: [edit], new: [edit] })
  await book.open(doc.id)
  expect(book.get(doc.id).edits).toEqual({ old: [edit], new: [edit] })
})

it('drops a stored prompt that was answered while the app was closed', async () => {
  const session = { trusted: true, ownerId: 'owner', vaultId: 'answered' }
  const { book, doc } = workspace(note('one two'), [], session)
  await book.open(doc.id)
  book.prompt(doc.id, { text: 'Count to two', model: 'fast' })
  const messages = [
    { id: 'q', author: 'user' as const, text: 'Count to two', at: '' },
    { id: 'a', author: 'ai' as const, text: 'One, two', at: '' },
  ]
  vi.mocked(getConversations).mockResolvedValueOnce([{ id: 'c', messages }])
  const later = new Book({ ...book.props })
  await later.open(doc.id)
  expect(later.get(doc.id).drafts.prompt).toMatchObject({ text: '', model: 'fast' })
})
