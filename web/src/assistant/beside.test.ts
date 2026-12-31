import { beforeEach, expect, it, vi } from 'vitest'
import { claimChanges, type Passage, type RunEvent } from '../api'
import type { Patch } from '../markdown/passages'
import { together } from './run/handover'
import { keyOf } from './state/ownChat'
import { chatPending, conversation, waiting } from './state/pageState'
import { follow, run } from './run/run'
import { file, note, workspace } from './testing'

// A chat that stays beside the notes that are open one after the other.

vi.mock('./run/run', async (original) => ({
  ...(await original<typeof import('./run/run')>()),
  run: vi.fn(),
  follow: vi.fn(),
}))
vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getChat: vi.fn(async (id: string) => ({ id, messages: [] })),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
  getCommentActivity: vi.fn(async () => ({})),
  getRuns: vi.fn(async () => []),
  claimChanges: vi.fn(async () => ({ taken: true })),
  reportOutcome: vi.fn(async () => ({})),
}))
beforeEach(() => {
  vi.mocked(run).mockReset()
  vi.mocked(follow).mockReset()
  vi.mocked(claimChanges).mockClear()
})

const a = note('hello from A', { id: 'a', path: 'A.md' })
const b = note('hello from B', { id: 'b', path: 'B.md' })
const capital: Patch = { from: 0, to: 5, quote: 'hello', replacement: 'Hello' }
const edit = { from: 0, to: 5, expected: 'hello', replacement: 'Hello' }
const answer: RunEvent = { done: true, reply: 'Done.', edits: [edit] }

/** The chat of A or one without a note, beside an open note. */
async function beside(chat = 'a') {
  const all = workspace(a, [a, b])
  const { book, options, vault } = all
  const texts: Record<string, string> = { a: a.text, b: b.text }
  const undo = vi.fn()
  const editNote = vi.fn(async (id: string, change: (text: string) => string) => {
    texts[id] = change(texts[id])
  })
  const read = vi.fn(async (id: string) => ({ ...(id === 'a' ? a : b), text: texts[id] }))
  Object.assign(vault, { editNote, read })
  Object.assign(options, {
    recent: {
      prepare(_: string, text: string, [patch]: Patch[]) {
        if (!text.includes(patch.quote)) throw new Error('Gone.')
        return { text: text.replace(patch.quote, patch.replacement), remember: undo }
      },
    },
  })
  const open = (doc: typeof a) => {
    vault.doc = doc
    return book.open(doc.id)
  }
  await open(a)
  book.chat = chat
  await book.load(chat)
  const send = (text: string, passages?: Passage[]) => {
    book.prompt(chat, { text, passages })
    return book.send(chat)
  }
  return { ...all, open, send, texts, undo, editNote, sent: () => vi.mocked(run).mock.lastCall![0] }
}

it.each(['a', keyOf('c')])('asks about the open note, and changes that one: %s', async (chat) => {
  const { open, send, sent, editor, book } = await beside(chat)
  await open(b)
  const about = new Set<string | undefined>()
  book.subscribe(() => about.add(chatPending(book.get(chat))?.user.pageId))
  vi.mocked(run).mockResolvedValue(answer)
  await send('Make it shorter')
  expect(sent()).toMatchObject({ pageId: 'b', baseRevision: 1, text: b.text })
  expect(sent().documentId).toBe(chat === 'a' ? 'a' : undefined)
  expect(editor.apply).toHaveBeenCalledWith(b.text, [capital], [])
  // The message belongs to the chat, and knows its note.
  expect(about).toContain('b')
  expect(book.get('b').conversations).toEqual([])
})

it('says nothing about another note while its own is open', async () => {
  const { send, sent } = await beside()
  vi.mocked(run).mockResolvedValue({ done: true, reply: 'Yes.' })
  await send('Is it good?')
  expect(sent()).toMatchObject({ documentId: 'a', text: a.text })
  expect(sent().pageId).toBeUndefined()
})

it('changes the note that a message was about when another one is open by then', async () => {
  const { open, send, editor, texts, undo } = await beside()
  let end = (_: RunEvent) => {}
  vi.mocked(run).mockReturnValue(new Promise((resolve) => (end = resolve)))
  const done = send('Capitalize it')
  await vi.waitFor(() => expect(run).toHaveBeenCalled())
  await open(b)
  end(answer)
  await done
  // The app makes the change itself, so that it can be undone in the note later.
  expect(claimChanges).toHaveBeenCalledWith(expect.any(String), { by: expect.any(String) }, expect.anything())
  expect(texts).toEqual({ a: 'Hello from A', b: b.text })
  expect(undo).toHaveBeenCalled()
  expect(editor.apply).not.toHaveBeenCalled()
})

it('changes another note in the editor once the owner has opened it from the chat', async () => {
  const { open, send, editor, texts } = await beside()
  let end = (_: RunEvent) => {}
  vi.mocked(run).mockReturnValue(new Promise((resolve) => (end = resolve)))
  const done = send('Capitalize B')
  await vi.waitFor(() => expect(run).toHaveBeenCalled())
  await open(b)
  end({
    done: true,
    reply: 'Done.',
    actions: [{ kind: 'edit', path: 'B.md', entry: b, edits: [edit] }],
  })
  await done
  expect(editor.apply).toHaveBeenCalledWith(b.text, [capital], [])
  expect(texts).toEqual({ a: a.text, b: b.text })
})

it('leaves the changes to the server once neither the note nor the chat shows', async () => {
  const { open, send, book, editor, editNote } = await beside()
  let end = (_: RunEvent) => {}
  vi.mocked(run).mockReturnValue(new Promise((resolve) => (end = resolve)))
  const done = send('Capitalize it')
  await vi.waitFor(() => expect(run).toHaveBeenCalled())
  await open(b)
  book.chat = 'b'
  vi.mocked(claimChanges).mockResolvedValueOnce({ outcome: 'applied' })
  end(answer)
  await done
  expect(claimChanges).toHaveBeenCalledWith(expect.any(String), {}, expect.anything())
  expect(editor.apply).not.toHaveBeenCalled()
  expect(editNote).not.toHaveBeenCalled()
})

it('changes nothing in a closed note whose words are others by now', async () => {
  const { open, send, book, texts, editNote } = await beside()
  let end = (_: RunEvent) => {}
  vi.mocked(run).mockReturnValue(new Promise((resolve) => (end = resolve)))
  const done = send('Capitalize it')
  await vi.waitFor(() => expect(run).toHaveBeenCalled())
  await open(b)
  texts.a = 'Something else'
  end(answer)
  await done
  expect(editNote).not.toHaveBeenCalled()
  expect(Object.values(book.get('a').missed)).toHaveLength(1)
})

it('points at several notes in one message, whose words are found again after an edit', async () => {
  const { open, send, book, sent, vault } = await beside()
  await open(b)
  book.follow(b)
  const quotes = [
    { id: 1, from: 0, to: 5, quote: 'hello' },
    { id: 2, from: 6, to: 10, quote: 'from', note: 'b' },
  ]
  book.prompt('a', { text: 'Compare @quote:1 and @quote:2', passages: quotes })
  vault.doc = { ...b, text: 'Oh, hello from B' }
  book.follow(vault.doc)
  const moved = [quotes[0], { ...quotes[1], from: 10, to: 14 }]
  expect(book.get('a').drafts.prompt.passages).toEqual(moved)
  vi.mocked(run).mockResolvedValue({ done: true, reply: 'The same.' })
  await send('Compare @quote:1 and @quote:2', moved)
  expect(sent()).toMatchObject({ pageId: 'b', passages: moved })
})

it('keeps messages about different notes apart while they wait', async () => {
  const { open, send, book, options } = await beside()
  vi.mocked(run).mockReturnValue(new Promise(() => {}))
  void send('One')
  await vi.waitFor(() => expect(run).toHaveBeenCalled())
  await send('Two')
  await open(b)
  await send('Three')
  await send('Four')
  const [two, three, four] = waiting(book.get('a'))
  expect([two.page, three.page, four.page]).toEqual([undefined, 'b', 'b'])
  expect(together(options, 'a', [two, three, four]).joined).toEqual([two.id])
  expect(together(options, 'a', [three, four]).joined).toEqual([three.id, four.id])
})

it('sends a message again about the note that it was about, whatever is open', async () => {
  const { open, send, book, sent } = await beside()
  await open(b)
  vi.mocked(run).mockResolvedValue({ done: true, reply: 'Yes.' })
  await send('Is it good?')
  const [was] = conversation(book.get('a'))!.messages
  await open(a)
  await book.again('a', was, { text: 'Is it bad?' }, '')
  expect(sent()).toMatchObject({ prompt: 'Is it bad?', pageId: 'b', text: b.text })
})

it('sends a folder chat without note text on its own, and with pageId beside an open note', async () => {
  const folder = file('Studies/Thesis', { id: 'f-thesis', kind: 'folder' })
  const all = workspace(b, [folder, b])
  const { book, vault, editor } = all
  vault.doc = null as unknown as typeof b
  book.chat = folder.id
  await book.load(folder.id)

  vi.mocked(run).mockResolvedValueOnce({ done: true, reply: 'Looked in Thesis.' })
  book.prompt(folder.id, { text: 'Summarize the thesis folder' })
  await book.send(folder.id)
  const alone = vi.mocked(run).mock.lastCall![0]
  expect(alone.documentId).toBe(folder.id)
  expect(alone.pageId).toBeUndefined()
  expect(alone.baseRevision).toBeUndefined()
  expect(alone.text).toBe('')

  // With a note open beside the folder chat, the run targets the note while keeping folder ownership.
  vault.doc = b
  await book.open(b.id)
  vi.mocked(run).mockResolvedValueOnce(answer)
  book.prompt(folder.id, { text: 'Capitalize it' })
  await book.send(folder.id)
  const withNote = vi.mocked(run).mock.lastCall![0]
  expect(withNote).toMatchObject({
    documentId: folder.id,
    pageId: b.id,
    baseRevision: 1,
    text: b.text,
  })
  expect(editor.apply).toHaveBeenCalledWith(b.text, [capital], [])
})
