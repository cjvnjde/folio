// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { ChatMessage } from '../../api'
import { type } from '../../ui/testing'
import { notify } from '../../ui/Toasts'
import { render } from '../../ui/testingDom'
import { Messages } from '../answer/Messages'
import { file, note, workspace } from '../testing'

vi.mock('../../ui/Toasts', () => ({ notify: vi.fn() }))

async function chat(items: ChatMessage[], taken: string[] = []) {
  const doc = note('hello world')
  const { options, book } = workspace(doc, [doc, ...taken.map((path) => file(path))])
  const create = vi.fn(async (path: string) => file(path))
  const trash = vi.fn(async () => {})
  Object.assign(options.vault, { create, trash })
  const onMenu = vi.fn()
  const actions = { book, versions: new Map(), show: vi.fn(), edit: vi.fn(), onMenu }
  const { host, button } = await render(<Messages chat {...{ doc, options, items, actions }} />)
  const box = () => document.querySelector<HTMLElement>('.ai-prompt-name')
  return {
    host,
    options,
    create,
    trash,
    onMenu,
    box,
    open: () => act(async () => button('Save as prompt').click()),
    name: () => box()!.querySelector('input')!,
    save: () => act(async () => box()!.querySelector('button')!.click()),
  }
}
const asked = (text: string, more: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'q',
  author: 'user',
  text,
  at: '',
  ...more,
})

it('saves a sent message under a name and can undo it', async () => {
  const passages = [{ id: 1, from: 0, to: 5, quote: 'hello' }]
  const { open, name, save, create, trash, onMenu, options } = await chat([
    asked('explain @quote:1 to a child', { passages }),
  ])
  await open()
  expect(onMenu).toHaveBeenLastCalledWith(true)
  expect(name().value).toBe('Explain to a child')
  type(name(), 'Simple/words ')
  await save()
  expect(create).toHaveBeenCalledWith('Prompts/Simple words.md', 'note', 'explain {{Quote}} to a child')
  expect(onMenu).toHaveBeenLastCalledWith(false)
  const [said, undo] = vi.mocked(notify).mock.lastCall!
  expect(said).toBe('Saved as “Simple words”. Type / in the chat to use it.')
  undo!()
  expect(trash).toHaveBeenCalledWith('Prompts/Simple words.md')
  expect(options.onError).not.toHaveBeenCalled()
})

it('keeps a prompt that has the name already', async () => {
  const { open, save, create } = await chat([asked('Plan')], ['prompts', 'prompts/Plan.md'])
  await open()
  await save()
  expect(create).toHaveBeenCalledWith('prompts/Plan (2).md', 'note', 'Plan')
})

it('is offered for the words of the owner only, and tells what went wrong', async () => {
  const { host, open, save, create, options } = await chat([
    { id: 'a', author: 'ai', text: 'Hello', at: '' },
    asked('Plan'),
  ])
  expect(host.querySelectorAll('[aria-label="Save as prompt"]')).toHaveLength(1)
  create.mockRejectedValue(new Error('No space left.'))
  await open()
  await save()
  expect(options.onError).toHaveBeenCalledWith('No space left.')
})
