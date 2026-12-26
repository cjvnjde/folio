// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { Activity, ChatMessage, ServerCall } from '../api'
import { Messages } from './Messages'
import type { ChatActions } from './MessageTools'
import { file, note, workspace } from './testing'
import { render } from './testingDom'

async function show(author: 'user' | 'ai', text: string) {
  const doc = note('hello')
  const message: ChatMessage = { id: author, author, text, at: '' }
  const { options } = workspace(doc, [doc, file('Plan.md', { id: 'plan' })])
  const { host } = await render(<Messages chat doc={doc} options={options} items={[message]} />)
  return host
}
const addresses = (host: HTMLElement) =>
  [...host.querySelectorAll('a')].map((link) => link.getAttribute('href'))

it.each(['user', 'ai'] as const)('opens the heading a link of the %s points at', async (author) => {
  const host = await show(
    author,
    '[Goals](Plan.md#goals), [plan](Plan.md), [below](#risks), [gone](Gone.md#a)',
  )
  expect(addresses(host)).toEqual(['/n/plan#goals', '/n/plan', '/n/page#risks', null])
})

it('never runs or loads what an answer brings along', async () => {
  const host = await show(
    'ai',
    [
      '<img src=x onerror=alert(1)> <a href="javascript:alert(1)">x</a> [y](javascript:alert(1))',
      '![z](javascript:alert(1)) ![local](/api/files/secret)',
      '<script>alert(1)</script>',
    ].join('\n\n'),
  )
  expect(host.querySelector('iframe, script, [onerror], [src]')).toBeNull()
  expect(addresses(host).filter(Boolean)).toEqual([])
})

it('leaves an embedded page of an answer running when the workspace renders again', async () => {
  const { doc, options } = workspace()
  const text = '```html-embed\n<button>1</button>\n```\n\n#plan'
  const answer = (onTag: () => void) => (
    <Messages
      chat
      doc={doc}
      options={{ ...options, onTag }}
      items={[{ id: 'a', author: 'ai', text, at: '' }]}
    />
  )
  const latest = vi.fn()
  const { host, update, button } = await render(answer(vi.fn()))
  const frame = host.querySelector('iframe')
  await update(answer(latest))
  expect(host.querySelector('iframe')).toBe(frame)
  await act(async () => button('#plan').click())
  expect(latest).toHaveBeenCalledWith('plan')
})

it('shows the files and passages a sent prompt refers to', async () => {
  const { doc, options, editor } = workspace(note('hello world'), [
    file('Plan.md', { id: 'plan' }),
    file('cat.png', { kind: 'asset' }),
  ])
  const passages = [{ id: 1, from: 0, to: 5, quote: 'hello' }]
  const text = 'Compare @selection:1 with @Plan.md and @cat.png <img src=x>'
  const { host, button } = await render(
    <Messages chat {...{ doc, options }} items={[{ id: 'q', author: 'user', text, passages, at: '' }]} />,
  )
  expect(host.querySelector('.ai-user-text')!.textContent).toBe(text + '\n')
  // Both open in the app, as they do from an answer.
  expect(host.querySelector('a.ai-mention')).toMatchObject({ target: '', pathname: '/n/plan' })
  expect(host.querySelectorAll('button img.ai-thumbnail')).toHaveLength(1)
  await act(async () => button('@selection:1').click())
  expect(editor.jump).toHaveBeenCalledWith(0, 5)
})

it('shows only the latest summary, after the message up to which it goes', async () => {
  const { doc, options } = workspace()
  const said = (id: string, summary?: string): ChatMessage => ({
    id,
    author: 'ai',
    text: id,
    summary,
    at: '',
  })
  const items = [said('one', 'Old summary'), said('two', '**New** summary'), said('three')]
  const { host } = await render(<Messages chat {...{ doc, options, items }} />)
  const [line, ...others] = host.querySelectorAll('details')
  expect(others).toEqual([])
  expect(line.querySelector('.ai-markdown')!.textContent.trim()).toBe('New summary')
  expect(line.previousElementSibling!.textContent.trim()).toBe('two')
})

it('shows a scheduled task once, below the last answer that changed it', async () => {
  const { doc, options } = workspace()
  const path = 'Prompts/Open tasks.md'
  Object.assign(options.tasks, { list: [{ id: 't', path, when: 'Every day at 8:00', writes: 'A.md' }] })
  Object.assign(options.vault, { at: () => undefined })
  const said = (id: string, tasks?: string[]): ChatMessage => ({ id, author: 'ai', text: id, tasks, at: '' })
  const items = [said('One.', [path]), said('Two.', [path]), said('Three.')]
  const { host } = await render(<Messages chat {...{ doc, options, items }} />)
  expect(host.querySelectorAll('.task-card')).toHaveLength(1)
  expect(host.querySelector('.task-card')!.previousElementSibling!.textContent).toContain('Two.')
})

it('shows what an answer changed only when asked, at each answer that did', async () => {
  const { doc, options } = workspace()
  const said = (id: string): ChatMessage => ({ id, author: 'ai', text: id, at: '' })
  const edits = {
    one: [
      { from: 0, to: 5, expected: 'hello', replacement: 'Hello' },
      { from: 11, to: 11, expected: '', replacement: '!' },
    ],
    three: [{ from: 0, to: 5, expected: 'Hello', replacement: '' }],
  }
  const onMenu = vi.fn()
  const items = [said('one'), said('two'), said('three')]
  const actions = { versions: new Map(), show: vi.fn(), edit: vi.fn(), onMenu }
  const { host } = await render(<Messages chat {...{ doc, options, items, edits, actions }} />)
  const answers = [...host.querySelectorAll('.ai-answer')]
  const button = (answer: Element) => answer.querySelector<HTMLElement>('button[aria-label="Show changes"]')
  expect(answers.map((answer) => !!button(answer))).toEqual([true, false, true])
  const changes = () =>
    [...document.querySelectorAll('.ai-edits :is(del, ins)')].map((el) => [el.localName, el.textContent])
  expect(changes()).toEqual([])
  await act(async () => button(answers[0])!.click())
  expect(changes()).toEqual([
    ['del', 'hello'],
    ['ins', 'Hello'],
    ['ins', '!'],
  ])
  // The chat stays open behind it.
  expect(onMenu.mock.lastCall![0]).toBe(true)
})

it('tells in one line what an answer is based on, and all of it after a click', async () => {
  const { doc, options } = workspace(note('hello'), [file('Seen.md', { id: 'seen' })])
  options.session.ai.servers = [{ name: 'Tracker', host: 'tracker.example' }]
  const server = (status: ServerCall['status']): Activity => ({
    kind: 'server',
    text: 'Used',
    server: { server: 'Tracker', tool: 'create_issue', arguments: '{"title":"A"}', status },
  })
  const activity: Activity[] = [
    { kind: 'search', text: 'Searched the web for', query: 'slow films', note: '8 results' },
    { kind: 'web', text: 'Read', url: 'https://www.bfi.org.uk/lists/1', note: '10 great slow films' },
    { kind: 'read', text: 'Read', path: 'Seen.md' },
    { kind: 'write', text: 'Created', path: 'Gone.md' },
    server('done'),
    server('declined'),
  ]
  const items: ChatMessage[] = [
    { id: 'q', author: 'user', text: 'Ask @tracker', at: '2026-01-01T00:00:00Z' },
    { id: 'a', author: 'ai', text: 'Three.', activity, at: '2026-01-01T00:00:48Z' },
    { id: 'b', author: 'ai', text: 'Hello.', at: '2026-01-01T00:01:00Z' },
  ]
  const folds = { open: {}, toggle: vi.fn() }
  const { host } = await render(<Messages chat {...{ doc, options, items, folds }} />)
  expect(host.querySelector('.ai-server')!.textContent).toBe('@tracker')
  const [list, ...others] = host.querySelectorAll('details')
  expect(others).toEqual([])
  expect(list.open).toBe(false)
  expect(list.querySelector('summary')!.textContent.trim()).toBe('Worked for 48 s')
  expect([...list.querySelectorAll('li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim())).toEqual([
    'Searched the web for “slow films” 8 results',
    'Read bfi.org.uk10 great slow films',
    'Read Seen.md',
    'Created Gone.md',
    'Used create_issue of Tracker{"title":"A"}',
    'Used create_issue of TrackerNot allowed{"title":"A"}',
  ])
  expect(addresses(list)).toEqual(['https://www.bfi.org.uk/lists/1', '/n/seen'])
})

it('has the icons and the arrows between versions under a message', async () => {
  const { doc, options } = workspace()
  const items: ChatMessage[] = [
    { id: 'q', author: 'user', text: 'Films', at: '' },
    { id: 'a', author: 'ai', text: '**Three.**', at: '' },
  ]
  const actions: ChatActions = {
    versions: new Map([['q', { at: 1, ends: ['p', 'q'] }]]),
    show: vi.fn(),
    again: vi.fn(),
    change: vi.fn(),
    edit: vi.fn(),
    onMenu: vi.fn(),
  }
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  const chat = (more: Partial<ChatActions> = {}) => (
    <Messages chat latest {...{ doc, options, items }} actions={{ ...actions, ...more }} />
  )
  const { host, update } = await render(chat())
  const [question, answer] = [...host.querySelectorAll('.ai-tools')]
  const names = (tools: Element) => [...tools.querySelectorAll('button')].map((b) => b.ariaLabel)
  expect(names(question)).toEqual([
    'Previous version',
    'Next version',
    'Copy',
    'Edit message',
    'Save as prompt',
  ])
  expect(names(answer)).toEqual(['Copy', 'Try again'])
  expect(question.textContent).toBe('2 of 2')
  const press = (tools: Element, name: string) =>
    act(async () => tools.querySelector<HTMLElement>(`[aria-label="${name}"]`)!.click())
  await press(question, 'Previous version')
  expect(actions.show).toHaveBeenCalledWith('p')
  await press(answer, 'Copy')
  expect(writeText).toHaveBeenCalledWith('**Three.**')
  await press(answer, 'Try again')
  expect(actions.again).toHaveBeenCalledWith(items[1])
  await press(question, 'Edit message')
  expect(actions.edit).toHaveBeenCalledWith({ id: 'q', text: 'Films' })

  await update(chat({ editing: { id: 'q', text: 'Films from 1970' } }))
  const field = host.querySelector('textarea')!
  expect(document.activeElement).toBe(field)
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })),
  )
  expect(actions.change).toHaveBeenCalledWith(items[0], 'Films from 1970')
  await update(chat({ again: undefined, change: undefined }))
  expect(host.querySelector('[aria-label="Try again"], [aria-label="Edit message"]')).toBeNull()
})
