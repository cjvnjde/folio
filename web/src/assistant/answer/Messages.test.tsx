// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { Activity, ChatCost, ChatMessage, Entry, ModelCost, ServerCall, StepStatus } from '../../api'
import { render } from '../../ui/testingDom'
import { notify } from '../../ui/Toasts'
import answerCss from './answer.css?raw'
import messagesCss from './messages.css?raw'
import questionsCss from './questions.css?raw'
import workCss from './work.css?raw'
import { Activity as Working, Messages } from './Messages'
import type { ChatActions } from './MessageTools'
import { file, note, workspace } from '../testing'

vi.mock('../../ui/Toasts', () => ({ notify: vi.fn() }))

const said = (id: string, summary?: string): ChatMessage => ({
  id,
  author: 'ai',
  text: id,
  summary,
  at: '',
})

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

it('makes links of the ones that an answer writes as notes do', async () => {
  const host = await show('ai', 'See [[Plan]], [[Plan#goals|the "goals"]] and [[Gone]], not `[[Plan]]`.')
  expect(addresses(host)).toEqual(['/n/plan', '/n/plan#goals', null])
  expect(host.querySelector('p')!.textContent).toBe('See Plan, the "goals" and Gone, not [[Plan]].')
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
  const { doc, options } = workspace(note('hello world'), [
    file('Plan.md', { id: 'plan' }),
    file('cat.png', { kind: 'asset' }),
  ])
  const passages = [{ id: 1, from: 0, to: 5, quote: 'hello' }]
  const text = 'Compare @quote:1 with @Plan.md and @cat.png <img src=x>'
  const { host } = await render(
    <Messages chat {...{ doc, options }} items={[{ id: 'q', author: 'user', text, passages, at: '' }]} />,
  )
  expect(host.querySelector('.ai-user-text')!.textContent).toBe(
    'Compare @quote 1 with @Plan.md and @cat.png <img src=x>\n',
  )
  // Both open in the app, as they do from an answer.
  expect(host.querySelector('a.ai-mention')).toMatchObject({ target: '', pathname: '/n/plan' })
  expect(host.querySelectorAll('button img.ai-thumbnail')).toHaveLength(1)
  // One line has all that went along. A picture opens large.
  const row = host.querySelector('.ai-attached')!
  expect([...row.children].map((one) => one.textContent)).toEqual(['1hello', ''])
})

it('leaves a sent message as it is when files change that it does not name', async () => {
  const doc = note('hello')
  const plan = file('Plan.md', { id: 'plan' })
  const items: ChatMessage[] = [{ id: 'q', author: 'user', text: 'Read @Plan.md and @New.md', at: '' }]
  const chat = (...entries: Entry[]) => (
    <Messages chat {...{ doc, items }} options={workspace(doc, [doc, plan, ...entries]).options} />
  )
  const { host, update } = await render(chat())
  const text = host.querySelector('.ai-user-text p')!.firstChild
  await update(chat(file('Other.md')))
  expect(host.querySelector('.ai-user-text p')!.firstChild).toBe(text)
  await update(chat(file('New.md')))
  expect(host.querySelectorAll('.ai-user-text a')).toHaveLength(2)
})

it('names files and MCP servers in an answer with the same labels as in a message', async () => {
  const doc = note('hello')
  const files = [doc, file('Trips/Plan.md', { id: 'plan' })]
  const { options } = workspace(doc, files)
  options.session.ai.servers = [{ name: 'English', host: 'english.example' }]
  const text =
    'I used **@English** for @Trips/Plan.md, not @Spanish, `@English`, [@English](https://a.example) or me@English.'
  const items: ChatMessage[] = [
    { id: 'q', author: 'user', text: 'Use @English for @Trips/Plan.md', at: '' },
    { id: 'a', author: 'ai', text, at: '' },
  ]
  const { host } = await render(<Messages chat {...{ doc, options, items }} />)
  const labels = (within: string) =>
    [...host.querySelectorAll<HTMLElement>(`${within} :is(.ai-server, .ai-mention)`)].map((label) => [
      label.className,
      label.textContent,
      label.getAttribute('href'),
      label.dataset.preview,
      label.getAttribute('aria-label'),
    ])
  expect(labels('.ai-message:not(.ai-user)')).toEqual([
    ['ai-server', '@English', null, undefined, null],
    ['ai-mention', '@Plan.md', '/n/plan', 'Trips/Plan.md', 'Trips/Plan.md'],
  ])
  expect(labels('.ai-user')).toEqual(labels('.ai-message:not(.ai-user)'))
})

it('labels a file in an answer once it is there, and leaves the answer alone until then', async () => {
  const doc = note('hello')
  const items: ChatMessage[] = [{ id: 'a', author: 'ai', text: 'I made @New.md for you', at: '' }]
  const chat = (...entries: Entry[]) => (
    <Messages chat {...{ doc, items }} options={workspace(doc, [doc, ...entries]).options} />
  )
  const { host, update } = await render(chat())
  const text = host.querySelector('.ai-markdown p')!.firstChild
  await update(chat(file('Other.md')))
  expect(host.querySelector('.ai-markdown p')!.firstChild).toBe(text)
  await update(chat(file('New.md')))
  expect(host.querySelector('.ai-markdown .ai-mention')!.textContent).toBe('@New.md')
  await update(chat())
  expect(host.querySelector('.ai-markdown')!.textContent.trim()).toBe('I made @New.md for you')
  expect(host.querySelector('.ai-mention')).toBeNull()
})

it('shows only the latest summary, after the message up to which it goes', async () => {
  const { doc, options } = workspace()
  const items = [said('one', 'Old summary'), said('two', '**New** summary'), said('three')]
  const { host } = await render(<Messages chat {...{ doc, options, items }} />)
  const [line, ...others] = host.querySelectorAll('details')
  expect(others).toEqual([])
  expect(line.querySelector('.ai-markdown')!.textContent.trim()).toBe('New summary')
  expect(line.previousElementSibling!.textContent.trim()).toBe('two')
})

it('shows a scheduled task once, below the last answer that changed it', async () => {
  const { doc, options } = workspace()
  const path = 'Automations/Open tasks.md'
  Object.assign(options.tasks, { list: [{ id: 't', path, when: 'Every day at 8:00', writes: 'A.md' }] })
  Object.assign(options.vault, { at: () => undefined })
  const said = (id: string, tasks?: string[]): ChatMessage => ({ id, author: 'ai', text: id, tasks, at: '' })
  const items = [said('One.', [path]), said('Two.', [path]), said('Three.')]
  const { host } = await render(<Messages chat {...{ doc, options, items }} />)
  expect(host.querySelectorAll('.task-card')).toHaveLength(1)
  expect(host.querySelector('.task-card')!.previousElementSibling!.textContent).toContain('Two.')
})

it('shows what an answer changed only when asked, at each note that it changed', async () => {
  const { doc, options } = workspace()
  const activity: Activity[] = [
    { kind: 'write', text: 'Edited', path: doc.path, changes: [{ before: 'hello you', after: 'Hello you' }] },
    { kind: 'write', text: 'Edited', path: 'Other.md', changes: [{ before: 'One\n', after: 'One\n\n' }] },
    { kind: 'write', text: 'Created', path: 'New.md' },
  ]
  const items = [{ ...said('one'), activity }, said('two')]
  const folds = { open: { one: true }, toggle: vi.fn() }
  const { host, update } = await render(<Messages chat {...{ doc, options, items, folds }} />)
  const card = () => document.querySelector('.ai-edits')
  const buttons = () => [...host.querySelectorAll<HTMLElement>('button[aria-label="Show changes"]')]
  const press = (button: HTMLElement) =>
    act(async () => {
      button.click()
      // The card comes and goes in several steps.
      await new Promise((done) => setTimeout(done, 50))
    })
  expect(buttons().map((button) => button.closest('li')!.textContent.replace(/\s+/g, ' ').trim())).toEqual([
    `Edited ${doc.path}`,
    'Edited Other.md',
  ])
  expect(card()).toBeNull()
  await press(buttons()[0])
  expect([...card()!.querySelectorAll('del, ins')].map((el) => [el.localName, el.textContent])).toEqual([
    ['del', 'hello'],
    ['ins', 'Hello'],
  ])
  expect(card()!.textContent).toBe('helloHello you')
  await press(buttons()[0])
  expect(card()).toBeNull()
  await press(buttons()[1])
  expect(card()!.textContent).toBe('Only the spacing changed.')
  await press(buttons()[1])

  // An answer to a comment has no such list, so the button is at the answer.
  const edits = { two: [{ from: 0, to: 5, expected: 'hello', replacement: '' }] }
  await update(<Messages {...{ doc, options, items, edits }} />)
  expect(buttons()).toHaveLength(1)
  await press(buttons()[0])
  expect(card()!.textContent).toBe('hello')
})

it('shows the changes while the mouse rests on the icon, and keeps them after a click', async () => {
  const { doc, options } = workspace()
  const edits = { one: [{ from: 0, to: 5, expected: 'hello', replacement: 'Hello' }] }
  const { host } = await render(
    <>
      <Messages {...{ doc, options, edits }} items={[said('one')]} />
      <input />
    </>,
  )
  // It is still there while it fades.
  const card = () => document.querySelector('.ai-edits:not([data-closed])')
  const button = host.querySelector<HTMLElement>('button[aria-label="Show changes"]')!
  const field = host.querySelector('input')!
  field.focus()
  vi.useFakeTimers()
  const mouse = (type: string, x = 0) =>
    act(async () => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x })
      button.dispatchEvent(Object.assign(event, { pointerType: 'mouse' }))
      await vi.advanceTimersByTimeAsync(500)
    })
  try {
    await mouse('pointermove')
    expect(card()).not.toBeNull()
    expect(document.activeElement).toBe(field)
    await mouse('pointermove', 40)
    await mouse('pointerleave')
    expect(card()).toBeNull()

    await mouse('pointermove')
    await mouse('pointerdown')
    await mouse('click')
    await mouse('pointerleave')
    expect(card()).not.toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it('lists what a helper did inside of its own line', async () => {
  const { doc, options } = workspace(note('hello'))
  const activity: Activity[] = [
    { kind: 'helper', text: 'Sent a helper for', query: 'papers', did: [{ kind: 'web', text: 'Read' }] },
    { kind: 'helper', text: 'Asked the advanced model', note: 'Failed' },
  ]
  const folds = { open: {}, toggle: vi.fn() }
  const items = [{ ...said('one'), activity }]
  const { host } = await render(<Messages chat {...{ doc, options, items, folds }} />)
  const [first, second] = host.querySelectorAll('.ai-did > ul > li')
  expect(first.querySelector('summary')!.textContent.trim()).toBe('Sent a helper for “papers”')
  expect([...first.querySelectorAll('li')].map((li) => li.textContent.trim())).toEqual(['Read'])
  expect(second.textContent.replace(/\s+/g, ' ')).toBe('Asked the advanced model Failed')
})

it('shows the plan while the assistant works, and later in the list', async () => {
  const { doc, options } = workspace(note('hello'))
  const activity = (last: StepStatus): Activity[] => [
    {
      kind: 'plan',
      text: 'Plan',
      steps: [
        { step: 'Find films', status: 'completed' },
        { step: 'Compare', status: 'in_progress' },
        { step: 'Write', status: last },
      ],
    },
    { kind: 'web', text: 'Read' },
  ]
  const folds = { open: {}, toggle: vi.fn() }
  const user: ChatMessage = { id: 'a-user', author: 'user', text: 'Films', at: '' }
  const working = (last: StepStatus, stream?: string) => (
    <Working
      pending={{ user, controller: new AbortController(), ai: true, activity: activity(last), stream }}
      {...{ doc, options, folds }}
    />
  )
  const { host, update } = await render(working('pending'))
  const steps = () =>
    [...host.querySelectorAll('.ai-plan li')].map((li) => [
      li.querySelector('svg')!.getAttribute('aria-label'),
      li.textContent,
    ])
  const now = [
    ['Done', 'Find films'],
    ['Now', 'Compare'],
    ['Open', 'Write'],
  ]
  expect(steps()).toEqual(now)
  expect(host.querySelector('[aria-current=step]')!.textContent).toBe('Compare')
  expect(host.querySelector('.ai-did .ai-plan')).toBeNull()
  // The assistant can say something between two steps. Only the answer takes the place of the plan.
  await update(working('pending', 'Next I compare them.'))
  expect(steps()).toHaveLength(3)
  await update(working('completed', 'Here they are.'))
  expect(steps()).toEqual([])
  const items = [{ ...said('one'), activity: activity('pending') }]
  await update(<Messages chat {...{ doc, options, items, folds }} />)
  expect(steps()).toEqual(now)
  expect(host.querySelector('.ai-did .ai-plan')).not.toBeNull()
})

it('keeps the plan in its place when the assistant begins to work and to write', async () => {
  const { doc, options } = workspace(note('hello'))
  const user: ChatMessage = { id: 'a-user', author: 'user', text: 'Films', at: '' }
  const plan: Activity = {
    kind: 'plan',
    text: 'Plan',
    steps: [
      { step: 'Find films', status: 'in_progress' },
      { step: 'Compare', status: 'pending' },
    ],
  }
  const working = (progress: string, activity: Activity[], stream = '') => (
    <Working
      pending={{ user, controller: new AbortController(), ai: true, progress, activity, stream }}
      {...{ doc, options, folds: { open: {}, toggle: vi.fn() } }}
    />
  )
  const { host, update } = await render(working('Searching notes…', [plan]))
  const first = host.querySelector('.ai-plan')
  const before = () => [...host.children].map((part) => part.textContent.trim())
  expect(before()).toEqual(['Searching notes…', 'Find filmsCompare'])
  await update(working('Reading a note…', [plan, { kind: 'search', text: 'Searched' }]))
  expect(host.querySelector('.ai-plan')).toBe(first)
  await update(working('', [plan], 'Next I compare them.'))
  expect(before()).toEqual(['Writing…', 'Find filmsCompare', 'Next I compare them.'])
  expect(host.querySelector('.ai-plan')).toBe(first)
})

it('has a line above the answer of a chat from the first word on, as the finished one', async () => {
  const { doc, options } = workspace(note('hello'))
  const user: ChatMessage = { id: 'a-user', author: 'user', text: 'Films', at: '' }
  const working = (progress: string, stream: string, chat = true) => (
    <Working
      pending={{ user, controller: new AbortController(), ai: true, progress, stream }}
      {...{ doc, options, folds: chat ? { open: {}, toggle: vi.fn() } : undefined }}
    />
  )
  const { host, update } = await render(working('', ''))
  // What is selected in it stays selected while more comes.
  await update(working('', 'First.\n\nSe'))
  const [first, second] = host.querySelectorAll('p')
  await update(working('', 'First.\n\nSecond.\n\nThird.'))
  expect([...host.querySelectorAll('p')].slice(0, 2)).toEqual([first, second])
  expect(first.isConnected && second.isConnected && second.textContent).toBe('Second.')
  await update(working('', ''))
  const parts = () => [...host.children].map((part) => part.textContent.trim())
  expect(parts()).toEqual(['Thinking'])
  await update(working('', 'Three films.'))
  expect(parts()).toEqual(['Writing…', 'Three films.'])
  await update(working('Checking the sources…', 'Three films.'))
  expect(parts()).toEqual(['Checking the sources…', 'Three films.'])
  // A finished comment has no such line.
  await update(working('', 'Three films.', false))
  expect(parts()).toEqual(['Three films.'])
})

it('has the same distances around an answered question while it writes and when it is done', async () => {
  const { doc, options } = workspace(note('hello'))
  const sheet = document.head.appendChild(document.createElement('style'))
  onTestFinished(() => sheet.remove())
  sheet.textContent = [messagesCss, workCss, questionsCss, answerCss].join('\n')
  const activity: Activity[] = [{ kind: 'question', text: 'Asked', query: 'Which color?', note: 'Blue' }]
  const user: ChatMessage = { id: 'a-user', author: 'user', text: 'Paint it', at: '' }
  const pending = { user, controller: new AbortController(), ai: true, activity, stream: 'Blue it is.' }
  const folds = { open: {}, toggle: vi.fn() }
  const { host } = await render(
    <>
      <div className="ai-log">
        <Messages chat {...{ doc, options, folds }} items={[user]} />
        <Working {...{ pending, doc, options, folds }} />
      </div>
      <div className="ai-log">
        <Messages chat {...{ doc, options, folds }} items={[{ ...said('a-ai'), activity }]} />
      </div>
    </>,
  )
  const [working, done] = [...host.querySelectorAll('.ai-log')].map((log) => {
    const answered = log.querySelector('.ai-answered')!
    const space = (el: Element, side: 'marginTop' | 'marginBottom') =>
      parseFloat(getComputedStyle(el)[side]) || 0
    // Two margins that meet are as high as the higher one.
    const between = (a: Element, b: Element) => Math.max(space(a, 'marginBottom'), space(b, 'marginTop'))
    return [
      between(answered.previousElementSibling!, answered),
      between(answered, answered.nextElementSibling!),
    ]
  })
  expect(done).toEqual([8, 12])
  expect(working).toEqual(done)
})

it('tells what an answer cost, and the chat until then', async () => {
  const { doc, options } = workspace(note('hello'))
  const model = (role: ModelCost['role'], name: string, cost?: number, exact?: boolean): ModelCost => ({
    ...{ role, model: name, calls: 2, read: 2000, cached: 1500, written: 100, cost, exact },
  })
  const folds = { open: {}, toggle: vi.fn() }
  const lines = async (cost: ModelCost[], soFar: ChatCost) => {
    const items = [{ ...said('one'), cost, soFar }]
    const { host } = await render(<Messages chat {...{ doc, options, items, folds }} />)
    return [...host.querySelectorAll('.ai-cost > div')].map((line) =>
      [...line.children].map((part) => part.textContent).join(': '),
    )
  }
  expect(await lines([model('default', 'openai/luna', 0.0234, true)], { cost: 0.0234, exact: true })).toEqual(
    ['luna: $0.023'],
  )
  expect(
    await lines([model('default', 'luna', 0.4), model('cheap', 'tiny', 0.0004)], { cost: 1.25 }),
  ).toEqual([
    'luna: about $0.40',
    'tiny helpers: under $0.001',
    'This answer: about $0.40',
    'Chat so far: about $1.25',
  ])
  expect(await lines([model('default', 'noname')], { cost: 0.45, atLeast: true })).toEqual([
    'noname: Price unknown',
    'Chat so far: at least $0.45',
  ])
  expect(await lines([model('default', 'noname')], { cost: 0, atLeast: true })).toEqual([
    'noname: Price unknown',
  ])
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
    'Read bfi.org.uk 10 great slow films',
    'Read Seen.md',
    'Created Gone.md',
    'Used create_issue of Tracker {"title":"A"}',
    'Used create_issue of Tracker Not allowed{"title":"A"}',
  ])
  expect(addresses(list)).toEqual(['https://www.bfi.org.uk/lists/1', '/n/seen'])
})

it('shows loaded and used skills in the thinking block and links /skill pills in messages', async () => {
  const skill = file('Skills/Meeting notes.md', { id: 'sk-1' })
  const { doc, options } = workspace(note('hello'), [skill])
  const activity: Activity[] = [
    { kind: 'skill', text: 'Used skill', note: 'Meeting notes', path: 'Skills/Meeting notes.md' },
    {
      kind: 'skill',
      text: 'Loaded skill',
      note: 'Literature review',
      path: 'Skills/Literature review/SKILL.md',
    },
  ]
  const items: ChatMessage[] = [
    { id: 'q', author: 'user', text: '/Meeting notes focus on budget', at: '2026-01-01T00:00:00Z' },
    { id: 'a', author: 'ai', text: 'Done.', activity, at: '2026-01-01T00:00:05Z' },
  ]
  const folds = { open: { a: true }, toggle: vi.fn() }
  const { host } = await render(<Messages chat {...{ doc, options, items, folds }} />)
  const pill = host.querySelector<HTMLAnchorElement>('.ai-user a.ai-mention')!
  expect(pill.textContent).toBe('/Meeting notes')
  expect(pill.getAttribute('href')).toBe('/n/sk-1')
  const steps = [...host.querySelectorAll('.ai-did li')].map((li) =>
    li.textContent.replace(/\s+/g, ' ').trim(),
  )
  expect(steps).toEqual(['Used skill Meeting notes', 'Loaded skill Literature review'])
  expect(host.querySelector('.ai-did a')!.getAttribute('href')).toBe('/n/sk-1')
})

it('shows sandbox Python runs with auditable inputs, copyable code, and output', async () => {
  const { doc, options } = workspace(note('hello'), [file('Seen.md', { id: 'seen' })])
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  const activity: Activity[] = [
    {
      kind: 'code',
      text: 'Ran Python',
      query: 'Paired t-test on data.csv',
      code: {
        code: 'import pandas as pd\nprint("p=0.0007")',
        files: ['Seen.md', 'Lab/data.csv'],
        stdout: 'p=0.0007\n',
        durationMs: 420,
      },
    },
    {
      kind: 'code',
      text: 'Ran Python',
      query: 'Curve fit',
      code: {
        code: '1 / 0',
        stderr: 'ZeroDivisionError: division by zero',
        exitCode: 1,
        durationMs: 85,
      },
    },
  ]
  const items: ChatMessage[] = [
    { id: 'q', author: 'user', text: 'Run stats', at: '2026-01-01T00:00:00Z' },
    { id: 'a', author: 'ai', text: 'Significant.', activity, at: '2026-01-01T00:00:04Z' },
  ]
  const folds = { open: { a: true }, toggle: vi.fn() }
  const { host } = await render(<Messages chat {...{ doc, options, items, folds }} />)
  const runs = [...host.querySelectorAll<HTMLDetailsElement>('.ai-code-row')]
  expect(runs).toHaveLength(2)
  expect(runs[0].querySelector('summary')!.textContent.replace(/\s+/g, ' ').trim()).toBe(
    'Ran Python “Paired t-test on data.csv” 0.4 s',
  )
  expect(runs[0].querySelector('.ai-code-files a')!.getAttribute('href')).toBe('/n/seen')
  expect(runs[0].querySelector('.ai-code-block pre')!.textContent).toBe(
    'import pandas as pd\nprint("p=0.0007")',
  )
  expect(runs[0].querySelector<HTMLDetailsElement>('.ai-code-sub')!.open).toBe(false)
  const copyBtn = runs[0].querySelector<HTMLButtonElement>('.ai-code-copy')!
  writeText.mockRejectedValueOnce(new Error('Not allowed'))
  await act(async () => copyBtn.click())
  expect(copyBtn.ariaLabel).toBe('Copy Python code')
  expect(notify).toHaveBeenCalledExactlyOnceWith('Could not copy. Allow clipboard access and try again.')
  await act(async () => copyBtn.click())
  expect(writeText).toHaveBeenCalledWith('import pandas as pd\nprint("p=0.0007")')
  expect(copyBtn.ariaLabel).toBe('Copied Python code')

  expect(runs[1].querySelector('summary')!.textContent.replace(/\s+/g, ' ').trim()).toBe(
    'Ran Python “Curve fit” Exit 1 · 85 ms',
  )
  expect(runs[1].querySelector('.ai-code-err')!.textContent).toBe('Exit 1')
  const errSub = runs[1].querySelector<HTMLDetailsElement>('.ai-code-sub')!
  expect(errSub.open).toBe(true)
  expect(errSub.querySelector('summary')!.textContent.trim()).toBe('Error output')
  expect(errSub.querySelector('pre')!.textContent).toBe('ZeroDivisionError: division by zero')
})

it('has the icons and the arrows between versions under a message', async () => {
  const { doc, options, book } = workspace()
  const items: ChatMessage[] = [
    {
      id: 'q',
      author: 'user',
      text: 'Films',
      passages: [{ id: 1, from: 0, to: 10, quote: 'slow films' }],
      at: '',
    },
    { id: 'a', author: 'ai', text: '**Three.**', at: '' },
  ]
  const actions: ChatActions = {
    book,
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
  expect(names(question)).toEqual(['Previous version', 'Next version', 'Copy', 'Edit message'])
  expect(names(answer)).toEqual(['Copy', 'Try again'])
  expect(question.textContent).toBe('2 of 2')
  const press = (tools: Element, name: string) =>
    act(async () => tools.querySelector<HTMLElement>(`[aria-label="${name}"]`)!.click())
  await press(question, 'Previous version')
  expect(actions.show).toHaveBeenCalledWith('p', expect.anything())
  await press(answer, 'Copy')
  expect(writeText).toHaveBeenCalledWith('**Three.**')
  await press(answer, 'Try again')
  expect(actions.again).toHaveBeenCalledWith(items[1])
  await press(question, 'Edit message')
  const { passages } = items[0]
  expect(actions.edit).toHaveBeenCalledWith({ id: 'q', text: 'Films', passages })

  const editing = { id: 'q', text: 'Films from 1970', passages }
  book.set(doc.id, { editing })
  await update(chat({ editing }))
  const field = host.querySelector('.ai-editing [contenteditable]')!
  expect(document.activeElement).toBe(field)
  expect(host.querySelector('.ai-attached')!.textContent).toBe('1slow films')
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })),
  )
  expect(actions.change).toHaveBeenCalledWith(items[0], { text: 'Films from 1970', passages })
  await update(chat({ again: undefined, change: undefined }))
  expect(host.querySelector('[aria-label="Try again"], [aria-label="Edit message"]')).toBeNull()
})

it('shows playable audio pills for audio files attached to a sent message', async () => {
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  onTestFinished(() => {
    pause.mockRestore()
    load.mockRestore()
  })
  const { doc, options } = workspace(note('hello'), [
    file('assets/scramble.mp3', { id: 'scramble', kind: 'asset' }),
  ])
  options.vault.assetURL = vi.fn(async (id) => `/files/${id}`)
  const { host } = await render(
    <Messages
      chat
      {...{ doc, options }}
      items={[{ id: 'q', author: 'user', text: 'Check @assets/scramble.mp3', at: '' }]}
    />,
  )
  await act(async () => {
    await vi.waitUntil(() => host.querySelector('.ai-attached .audio-pill audio')?.getAttribute('src'))
  })
  const pill = host.querySelector('.ai-attached .audio-pill')!
  expect(pill.querySelector('.audio-pill-name')!.textContent).toBe('scramble')
  expect(pill.querySelector('audio')!.getAttribute('src')).toBe('/files/scramble')
})

it('shows collapsible bulk screening rows, auto-loaded skills, and decision model cost', async () => {
  const { doc, options } = workspace(note('hello'), [file('Skills/Weekly Review.md', { id: 'skill-weekly' })])
  const activity: Activity[] = [
    { kind: 'skill', text: 'Loaded skill', note: 'Weekly Review · auto', path: 'Skills/Weekly Review.md' },
    {
      kind: 'decision',
      text: 'Screened 6 notes for',
      query: 'Has open action items',
      note: '2 matched',
      screen: {
        matchedLabel: 'Yes',
        otherLabel: 'No',
        matched: ['Roadmap', 'Sync Notes'],
        other: ['Archive/Retro', 'Journal/May'],
        otherMore: 2,
      },
    },
  ]
  const cost: ModelCost[] = [
    {
      role: 'default',
      model: 'lab/chat',
      calls: 1,
      read: 1000,
      cached: 0,
      written: 100,
      cost: 0.01,
      exact: true,
    },
    {
      role: 'decision',
      model: 'lab/decider',
      calls: 6,
      read: 3000,
      cached: 0,
      written: 6,
      cost: 0.0005,
      exact: true,
    },
  ]
  const folds = { open: { one: true }, toggle: vi.fn() }
  const { host } = await render(
    <Messages
      chat
      {...{ doc, options, folds }}
      items={[{ ...said('one'), activity, cost, soFar: { cost: 0.0105, exact: true } }]}
    />,
  )
  const skillRow = host.querySelector('.ai-did li')!
  expect(skillRow.querySelector('a')!.textContent).toBe('Weekly Review')
  expect(skillRow.querySelector('small')!.textContent).toBe('auto')

  const screenRow = host.querySelector('.ai-screen-row')!
  expect(screenRow.querySelector('summary')!.textContent).toContain(
    'Screened 6 notes for “Has open action items” 2 matched',
  )
  expect(screenRow.querySelector('.ai-screen-yes')!.textContent).toBe('Yes (2)')
  expect(screenRow.querySelector('.ai-screen-no')!.textContent).toBe('No (4)')
  expect(screenRow.querySelector('.ai-screen-panel')!.textContent).toContain('+2 more')

  const costLines = [...host.querySelectorAll('.ai-cost > div')].map((line) =>
    [...line.children].map((part) => part.textContent).join(': '),
  )
  expect(costLines).toContain('decider decisions: under $0.001')
})
