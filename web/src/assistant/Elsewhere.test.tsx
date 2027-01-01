// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { Activity, ChatMessage } from '../api'
import { render } from '../ui/testingDom'
import { Elsewhere } from './Elsewhere'
import { keyOf } from './state/ownChat'
import type { Pending } from './state/pageState'
import { workspace } from './testing'

const user: ChatMessage = { id: 'a-user', author: 'user', text: 'Compare my trips', at: '' }
const activity: Activity[] = [{ kind: 'search', text: 'Searched for “trip”' }]
const at = (conversationId: string, more: Partial<Pending> = {}): Pending => ({
  ai: true,
  user,
  conversationId,
  controller: new AbortController(),
  activity,
  progress: 'Reading a note…',
  ...more,
})

async function label(shown: string) {
  const { doc, options, book } = workspace()
  const element = (shown: string) => <Elsewhere {...{ book, options, shown }} />
  const { host, update } = await render(element(shown))
  return {
    book,
    note: doc.id,
    goToChat: vi.mocked(options.goToChat),
    set: (key: string, change: Parameters<typeof book.set>[1]) => act(async () => book.set(key, change)),
    see: (shown: string) => update(element(shown)),
    text: () => [...(host.querySelector('.ai-elsewhere')?.children ?? [])].map((part) => part.textContent),
    press: () => act(async () => host.querySelector<HTMLElement>('.ai-elsewhere')!.click()),
    card: () => document.querySelector('.ai-work-card[data-open]'),
  }
}

it('says what the assistant does in the chat of another note', async () => {
  const { note, set, see, text } = await label('other')
  expect(text()).toEqual([])
  await set(note, { conversationId: 'c', running: [at('c')] })
  expect(text()).toEqual(['Reading a note…', 'Page'])
  // Its own page shows the chat.
  await see(note)
  expect(text()).toEqual([])
  // Another chat of the note is open there.
  await set(note, { conversationId: 'd' })
  expect(text()).toEqual(['Reading a note…', 'Page'])
  // A comment is not a chat.
  await see('other')
  await set(note, { running: [at('c', { conversationId: undefined, threadId: 't' })] })
  expect(text()).toEqual([])
})

it('lists on a click what it did, and leads to the chat', async () => {
  const { note, set, press, card, goToChat, text } = await label('other')
  await set(note, { conversationId: 'c', running: [at('c')] })
  await set(keyOf('own'), { conversationId: 'own', running: [at('own')] })
  await press()
  const chats = () => [...card()!.querySelectorAll<HTMLElement>('.ai-work-chat')]
  expect(chats().map((chat) => [...chat.children].map((part) => part.textContent))).toEqual([
    ['Compare my trips', 'Page'],
    ['Compare my trips'],
  ])
  expect(card()!.textContent).toContain('Searched for “trip”')
  // One of them is done, and the other goes on.
  await set(keyOf('own'), { running: [], unread: [{ chat: 'own', question: 'a-user' }] })
  expect(text()).toEqual(['', 'New answer'])
  expect(chats()).toHaveLength(1)
  await act(async () => chats()[0].click())
  expect(goToChat).toHaveBeenCalledExactlyOnceWith({ id: 'c', documentId: note })
  expect(card()).toBeNull()
})

it('goes to the chat at once when there is something to read or to answer', async () => {
  const { note, set, press, card, goToChat, text } = await label('other')
  await set(note, { conversationId: 'c', unread: [{ chat: 'c', question: 'a-user' }] })
  expect(text()).toEqual(['', 'New answer', 'Page'])
  await press()
  expect(goToChat).toHaveBeenLastCalledWith({ id: 'c', documentId: note })
  await set(note, { errors: { c: 'The provider refused.' } })
  expect(text()).toEqual(['', 'No answer', 'Page'])
  const question = { id: 'q' } as Pending['question']
  await set(keyOf('own'), { conversationId: 'own', running: [at('own', { question, progress: '' })] })
  expect(text()).toEqual(['', 'Waiting for your answer', 'Compare my trips'])
  await press()
  expect(goToChat).toHaveBeenLastCalledWith({ id: 'own', documentId: undefined })
  expect(card()).toBeNull()
})

it('does not open the list by itself with the next work', async () => {
  const { note, set, press, card } = await label('other')
  await set(note, { conversationId: 'c', running: [at('c')] })
  await press()
  expect(card()).not.toBeNull()
  await set(note, { running: [], unread: [{ chat: 'c', question: 'a-user' }] })
  await set(note, { running: [at('c')], unread: [] })
  expect(card()).toBeNull()
})
