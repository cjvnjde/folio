// @vitest-environment jsdom
import { act, createRef, useSyncExternalStore } from 'react'
import { expect, it, vi } from 'vitest'
import type { Entry, Passage, ServerInfo } from '../../api'
import { render } from '../../ui/testingDom'
import type { Pending } from '../state/pageState'
import { Queue } from './Queue'
import { file, note, workspace } from '../testing'

const passage: Passage = { id: 1, from: 0, to: 5, quote: 'hello' }

async function queue(
  texts: string[],
  pending?: { text?: string; threadId?: string; conversationId?: string },
  files: Entry[] = [],
) {
  const open = note('hello world')
  const { options, book, doc } = workspace(open, [open, ...files])
  options.session.ai.servers = [{ name: 'Tracker', host: 'tracker.example' }] as ServerInfo[]
  const list = texts.map((text) => ({
    id: text,
    conversationId: 'c',
    text,
    passages: text.includes('@quote') ? [passage] : undefined,
  }))
  const waits = [...list, { id: 'x', conversationId: 'other', text: 'Elsewhere' }]
  book.set(doc.id, { drafts: { ...book.get(doc.id).drafts, queue: waits } })
  const user = { id: 'r-user', author: 'user' as const, text: pending?.text ?? 'One', at: '' }
  const controller = new AbortController()
  const conversationId = pending?.threadId ? undefined : 'c'
  const running: Pending = {
    ai: true,
    threadId: pending?.threadId,
    conversationId: pending?.conversationId ?? conversationId,
    user,
    controller,
  }
  book.set(doc.id, { conversationId: 'c', pending: pending && running })
  const sendNow = vi.spyOn(book, 'sendNow').mockResolvedValue()
  const input = createRef<HTMLElement>()
  function Shown() {
    const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
    return <Queue {...{ book, page, doc, options, input }} />
  }
  const { host } = await render(<Shown />)
  const rows = () => [...host.querySelectorAll('li')]
  const button = (row: number, label: string) =>
    rows()[row].querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  return {
    book,
    doc,
    sendNow,
    button,
    host,
    texts: () => rows().map((row) => row.textContent),
    click: (row: number, label: string) => act(async () => button(row, label).click()),
  }
}

it('lists the messages of the open chat that wait, to send, change or remove them', async () => {
  const { book, doc, sendNow, click, texts, host } = await queue(['Two', 'Three', 'Four'], {})
  expect(texts()).toEqual(['Two', 'Three', 'Four'])
  await click(1, 'Send now')
  expect(sendNow).toHaveBeenCalledWith(doc.id, expect.objectContaining({ text: 'Three' }))
  await click(2, 'Edit')
  expect(texts()).toEqual(['Two', 'Three'])
  expect(book.get(doc.id).drafts.prompt.text).toBe('Four')
  await click(0, 'Remove')
  await click(0, 'Remove')
  expect(host.textContent).toBe('')
})

it('keeps a message back that is about another file than the answer', async () => {
  const { book, doc, button } = await queue(['Two'], {})
  const about = (now?: string, then?: string) =>
    act(async () => {
      const { drafts, pending } = book.get(doc.id)
      const waits = drafts.queue.map((one) => ({ ...one, open: then ? { id: then } : undefined }))
      book.set(doc.id, { drafts: { ...drafts, queue: waits }, pending: { ...pending!, open: now } })
    })
  await about('paper', 'table')
  expect(button(0, 'Send now').title).toBe('It waits for the answer because another file is open')
  await about('paper', 'paper')
  expect(button(0, 'Send now').disabled).toBe(false)
  await about('paper')
  expect(button(0, 'Send now').disabled).toBe(false)
})

it('keeps a message back that is about another note than the answer', async () => {
  const { book, doc, button } = await queue(['Two'], {})
  const about = (now?: string, then?: string) =>
    act(async () => {
      const { drafts, pending } = book.get(doc.id)
      const waits = drafts.queue.map((one) => ({ ...one, page: then }))
      book.set(doc.id, { drafts: { ...drafts, queue: waits }, pending: { ...pending!, page: now } })
    })
  await about('budget', undefined)
  expect(button(0, 'Send now').title).toBe('It waits for the answer because it is about another note')
  await about('budget', 'budget')
  expect(button(0, 'Send now').disabled).toBe(false)
})

it('says why a message has to wait for the answer', async () => {
  const { button } = await queue(['Two', 'Shorten @quote:1', 'Ask @Tracker'], {})
  const why = [0, 1, 2].map((row) => button(row, 'Send now'))
  expect(why.map(({ disabled }) => disabled)).toEqual([false, true, true])
  expect(why.map(({ title }) => title)).toEqual([
    'Send now',
    'It waits for the answer because of what it points at',
    'It waits for the answer because of Tracker',
  ])
  const same = await queue(['Ask @Tracker again'], { text: 'Ask @tracker' })
  expect(same.button(0, 'Send now').disabled).toBe(false)
  const comment = await queue(['Two'], { threadId: 't' })
  expect(comment.button(0, 'Send now').title).toBe('It waits for the comment')
  const away = await queue(['Two'], { conversationId: 'other' })
  expect(away.button(0, 'Send now').title).toBe('It waits for the answer in another chat')
  const idle = await queue(['Shorten @quote:1'])
  expect(idle.button(0, 'Send now').disabled).toBe(false)
})

it('keeps a message back that names a skill which the work under way does not have', async () => {
  const skills = [file('Skills/Weekly.md')]
  const { button } = await queue(['/Weekly go'], {}, skills)
  expect(button(0, 'Send now').title).toBe('It waits for the answer because of /Weekly')
  const same = await queue(['/Weekly again'], { text: 'Do /weekly' }, skills)
  expect(same.button(0, 'Send now').disabled).toBe(false)
})
