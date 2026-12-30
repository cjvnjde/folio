import { expect, it } from 'vitest'
import type { ChatInfo } from '../api'
import { chatAt, chatLinks, linkToChat, withChatNames } from './links'

const chat = (fields: Partial<ChatInfo> = {}): ChatInfo => ({
  id: 'a1b2',
  title: 'Slow films',
  at: '2026-12-29T12:00:00Z',
  ...fields,
})

it('points at a chat by its ID, with a note, a folder or neither', () => {
  const text = `See @${linkToChat(chat())}, @${linkToChat(chat({ documentId: 'n-1' }))} and @${linkToChat(chat({ documentId: 'f-1', folder: true }))}.`
  expect(text).toBe(
    'See @[Slow films](/chat/a1b2), @[Slow films](/n/n-1#chat-a1b2) and @[Slow films](/chat/a1b2?folder=f-1).',
  )
  const found = chatLinks(text)
  expect(found.map(({ from, to }) => text.slice(from, to))).toEqual([
    '@[Slow films](/chat/a1b2)',
    '@[Slow films](/n/n-1#chat-a1b2)',
    '@[Slow films](/chat/a1b2?folder=f-1)',
  ])
  expect(found.map(({ address }) => chatAt(address))).toEqual([
    { id: 'a1b2' },
    { id: 'a1b2', documentId: 'n-1' },
    { id: 'a1b2', documentId: 'f-1', folder: true },
  ])
})

it('keeps a name with the marks of Markdown and the names of files as it is', () => {
  const title = 'Is [this] *one* in @Plans/Trip.md \\ `ok`?'
  const text = `@${linkToChat(chat({ title }))}`
  expect(chatLinks(text)).toEqual([{ from: 0, to: text.length, title, address: '/chat/a1b2' }])
  // Nothing in it can be taken for the name of a file.
  expect(text).not.toMatch(/\s@/)
})

it('takes no other link for a chat', () => {
  expect(chatLinks('[Slow films](/chat/a1b2) @[Plan](/n/n-1) @[x](https://a.example/chat/1)')).toEqual([])
  for (const address of ['/chat/', '/n/n-1#next-steps', '/n/n-1', 'https://a.example/chat/a', undefined])
    expect(chatAt(address)).toBeUndefined()
})

it('leaves only the name for a line of text', () => {
  expect(withChatNames('As in @[Slow films](/chat/a1b2), but new')).toBe('As in @Slow films, but new')
})
