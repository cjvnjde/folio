// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { expect, it, vi } from 'vitest'
import type { Thread } from '../../api'
import { render } from '../../ui/testingDom'
import { contextLimit } from '../message/context'
import { file, note, workspace } from '../testing'
import { paste, press, typeInto } from '../field/testingField'
import { Threads } from './Threads'

/** An open comment beside its passage. `saved` has the texts of the saved prompts by path. */
async function comment(saved: Record<string, string> = {}, plans = 0) {
  const doc = note('hello world')
  const many = Array.from({ length: plans }, (_, i) => file(`Plan ${i}.md`))
  const entries = [doc, file('Trip.md'), ...many, ...Object.keys(saved).map((path) => file(path))]
  const { options, book, vault } = workspace(doc, entries)
  options.session.ai.servers = [{ name: 'Tracker', host: 'tracker.example.org' }]
  Object.assign(vault, { read: async (id: string) => ({ ...doc, ...file(id), text: saved[id] }) })
  const submit = vi.spyOn(book, 'comment').mockResolvedValue(true)
  const id = book.newThread(doc, { from: 0, to: 5, quote: 'hello' })
  const props = { book, doc, options, active: id, floating: true, select: vi.fn() }
  function Margin() {
    const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
    return <Threads {...props} page={page} comment={vi.fn()} reattach={vi.fn()} close={vi.fn()} />
  }
  const shown = await render(<Margin />)
  const field = shown.host.querySelector<HTMLElement>('[role="textbox"]')!
  await act(async () => field.focus())
  return {
    ...shown,
    vault,
    submit,
    doc,
    book,
    id,
    type: (text: string) => typeInto(field, text),
    draft: () => book.get(doc.id).drafts.inputs[id]?.text ?? '',
    offered: () => [...document.querySelectorAll('[role="option"] > span')].map((o) => o.textContent),
    row: () => [...shown.host.querySelectorAll('.ai-attachment')].map((one) => one.textContent),
  }
}

it('names files and MCP servers behind an "@", like the chat', async () => {
  const { type, offered, draft, row, submit, id } = await comment()
  await type('Ask @tr')
  expect(offered()).toEqual(['Tracker', 'Trip'])
  await press('Enter')
  await type('about @tri')
  await press('Enter')
  expect(draft()).toBe('Ask @Tracker about @Trip.md ')
  expect(row()).toEqual(['Trip.md'])
  expect(document.querySelector('[role="option"]')).toBeNull()
  await press('Enter')
  expect(submit).toHaveBeenCalledOnce()
  expect(submit.mock.calls[0][1].thread.id).toBe(id)
})

it('has only the commands that make sense in a comment, and the saved prompts', async () => {
  const { type, offered, draft } = await comment({ 'Prompts/Shorter.md': 'Say it shorter.' })
  await type('/')
  expect(offered()).toEqual(['From vault', 'From device', 'Shorter'])
  await type('sho')
  await press('Enter')
  await vi.waitFor(() => expect(draft()).toBe('Say it shorter.'))
})

it('adds a picture from the clipboard', async () => {
  const { vault, draft } = await comment()
  Object.assign(vault, { upload: async ({ name }: File) => file(name, { kind: 'asset' }) })
  await paste([new File(['png'], 'image.png', { type: 'image/png' })])
  expect(draft()).toBe('@image.png ')
})

it('formats a comment while it is typed', async () => {
  const { type, draft, host } = await comment()
  await type('**Now**')
  expect(draft()).toBe('**Now**')
  expect(host.querySelector('.ai-compact .cm-content')!.textContent).toBe('Now')
})

it('does not send more files than the assistant takes', async () => {
  const { host, button, book, doc, id, submit } = await comment({}, contextLimit + 1)
  const names = Array.from({ length: contextLimit + 1 }, (_, i) => `@Plan ${i}.md`)
  await act(async () => book.input(doc.id, id, names.join(' ')))
  expect(host.querySelector('.ai-comment-field [role="status"]')!.textContent).toBe(
    `Include at most ${contextLimit} files and folders.`,
  )
  expect(button('Post comment').disabled).toBe(true)
  await press('Enter')
  expect(submit).not.toHaveBeenCalled()
})

it('does not count an active @Folder/ mention toward the file limit', async () => {
  const plans = { id: 'Plans', path: 'Plans', kind: 'folder' as const, revision: 1, size: 0, hash: 'p' }
  const { vault, doc, book, id, type, offered } = await comment({}, contextLimit - 1)
  vault.entries.push(plans, file('Plans/Item.md'))
  const names = Array.from({ length: contextLimit - 1 }, (_, i) => `@Plan ${i}.md`)
  await act(async () => book.input(doc.id, id, `${names.join(' ')} `))
  await type('@Plans/')
  expect(offered()).toContain('Item')
})

it('shows in the message what it names', async () => {
  const { doc, options, book } = workspace(note('hello world'), [note('hello world'), file('Trip.md')])
  options.session.ai.servers = [{ name: 'Tracker', host: 'tracker.example.org' }]
  const at = '2026-05-06T09:00:00Z'
  const messages = [{ id: 'm', author: 'user' as const, text: 'See @Trip.md and @nobody', at }]
  const thread = { id: 't', from: 0, to: 5, quote: 'hello', status: 'open', messages }
  const { host } = await render(
    <Threads
      {...{ book, options, active: 't', floating: true, page: book.get(doc.id) }}
      doc={{ ...doc, threads: [thread as unknown as Thread] }}
      {...{ select: vi.fn(), comment: vi.fn(), reattach: vi.fn(), close: vi.fn() }}
    />,
  )
  const named = [...host.querySelectorAll('.ai-thread-log .ai-mention')].map((one) => one.textContent)
  expect(named).toEqual(['@Trip.md'])
})

it('shows reference preview when clicking a file chip and returns focus to the comment field on Escape', async () => {
  const { host, type } = await comment({ 'Trip.md': 'Trip notes' })
  await type('@Trip.md ')
  const chip = host.querySelector<HTMLButtonElement>('button.ai-mention')!
  expect(chip).not.toBeNull()
  await act(async () => chip.click())
  expect(document.activeElement).toBe(chip)
  await act(async () => {
    chip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(document.activeElement).toBe(host.querySelector('[role="textbox"]'))
})
