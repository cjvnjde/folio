// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { getTaskTools, type Entry, type Task } from '../api'
import type { EditorHandle } from '../editor/types'
import type { Vault } from '../sync/types'
import { pageAddress } from '../vault/address'
import { render } from '../ui/testing'
import { notify } from '../ui/Toasts'
import { TaskCards } from './TaskCards'
import { TaskList } from './TaskList'
import { PageSchedule } from './TaskStrip'
import type { Tasks } from './useTasks'

// jsdom has no modal dialogs.
vi.mock('../ui/Modal', () => ({ Modal: ({ children }: { children: ReactNode }) => children }))
vi.mock('../ui/Toasts', () => ({ notify: vi.fn() }))
vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getTaskTools: vi.fn(),
}))

const task = (fields: Partial<Task> = {}): Task => ({
  id: 'open',
  path: 'Automations/Open tasks.md',
  hash: 'h1',
  schedule: 'every day at 8:00',
  when: 'Every day at 8:00',
  writes: 'Today.md',
  on: false,
  ...fields,
})
const tasksOf = (...list: Task[]) =>
  ({
    list,
    known: true,
    zone: '',
    askFirst: true,
    refresh: vi.fn(),
    turnOn: vi.fn(async () => {}),
    turnOff: vi.fn(async () => {}),
    run: vi.fn(async () => {}),
  }) satisfies Tasks
const vault = { entries: [], at: () => undefined } as unknown as Vault

async function show(node: ReactNode) {
  const { host } = render(node)
  await act(async () => {})
  const button = (name: string) =>
    [...host.querySelectorAll('button')].find((b) => (b.ariaLabel ?? b.textContent.trim()) === name)
  return {
    host,
    button,
    press: (name: string) => act(async () => button(name)!.click()),
    toggle: () => act(async () => host.querySelector<HTMLInputElement>('[role=switch]')!.click()),
  }
}
const strip = (tasks: Tasks) =>
  show(
    <PageSchedule
      {...{ tasks, vault }}
      task={tasks.list[0]}
      id="open"
      name="Open tasks"
      editor={{ current: null }}
      servers={[]}
      editing={false}
      setEditing={vi.fn()}
    />,
  )

beforeEach(() => vi.clearAllMocks())

it('tells above the prompt when it runs, and runs only one that is on', async () => {
  const off = await strip(tasksOf(task()))
  expect(off.host.querySelector('.task-about')!.textContent).toBe('Every day at 8:00 · writes to Today')
  expect(off.button('Run now')).toBeUndefined()

  const calls = [
    { server: 'Tracker', tool: 'list_issues', arguments: '{}', status: 'done' as const },
    { server: 'Tracker', tool: 'create_issue', arguments: '{}', status: 'declined' as const },
  ]
  const last = { at: new Date().toISOString(), text: 'Listed three.', calls }
  const tasks = tasksOf(task({ on: true, last, servers: ['Tracker'] }))
  const on = await strip(tasks)
  expect(on.host.textContent).toContain('uses Tracker')
  expect(on.host.querySelector('.task-result')!.textContent).toBe('Listed three. Used Tracker.')
  await on.press('Run now')
  expect(tasks.run).toHaveBeenCalledWith(tasks.list[0])
  await on.toggle()
  expect(tasks.turnOff).toHaveBeenCalledWith(tasks.list[0])

  const running = await strip(tasksOf(task({ on: true, running: true, last })))
  expect(running.button('Run now')!.disabled).toBe(true)
  expect(running.host.textContent).toContain('Running…')
})

it('says why a task waits, and goes on when the owner agrees', async () => {
  const tasks = tasksOf(task({ on: true, paused: 'changed' }))
  const changed = await strip(tasks)
  expect(changed.host.querySelector('.task-warning')!.textContent).toMatch(/something other than you/)
  expect(changed.host.querySelector('[role=switch]')).toBeNull()
  expect(changed.button('Run now')).toBeUndefined()
  await changed.press('Continue')
  expect(tasks.turnOn).toHaveBeenCalledWith(tasks.list[0], [])

  const project = await strip(tasksOf(task({ on: true, paused: 'project' })))
  expect(project.host.querySelector('.task-warning')!.textContent).toMatch(/changed a project note/)

  const skill = await strip(tasksOf(task({ on: true, paused: 'skill' })))
  expect(skill.host.querySelector('.task-warning')!.textContent).toMatch(/changed a skill/)

  const last = { at: new Date().toISOString(), text: 'The model is gone.', failed: true }
  const failed = await strip(tasksOf(task({ on: true, paused: 'failed', last })))
  expect(failed.host.querySelector('.task-warning')!.textContent).toBe(
    'Paused after it failed several times. The model is gone.',
  )

  // What can't run can't be turned on either.
  const broken = await strip(tasksOf(task({ problem: 'Say when it runs.' })))
  expect(broken.host.querySelector<HTMLInputElement>('[role=switch]')!.disabled).toBe(true)
  expect(broken.host.textContent).toContain('Say when it runs.')
})

it('shows why a task could not be turned on', async () => {
  const tasks = tasksOf(task())
  tasks.turnOn.mockRejectedValue(new Error('This prompt just changed.'))
  const { toggle } = await strip(tasks)
  await toggle()
  expect(notify).toHaveBeenCalledWith('This prompt just changed.')
})

it('says that a task that got its schedule back stays on', async () => {
  const saved = task({ on: true })
  const tasks = tasksOf()
  tasks.refresh.mockResolvedValue({ tasks: [saved] })
  tasks.turnOff.mockRejectedValue(new Error('No connection.'))
  const setEditing = vi.fn()
  const { press } = await show(
    <PageSchedule
      {...{ tasks, setEditing }}
      id="open"
      name="Open tasks"
      vault={{ ...vault, flush: vi.fn(), sync: vi.fn() }}
      editor={{ current: { getText: () => 'List them.', revise: () => true } as unknown as EditorHandle }}
      servers={[]}
      editing
    />,
  )
  await press('Save')
  expect(tasks.turnOff).toHaveBeenCalledWith(saved)
  expect(setEditing).toHaveBeenCalledWith(false)
  expect(notify).toHaveBeenCalledWith('No connection.')
})

it('asks which tools may change something before it turns a task on', async () => {
  const tool = (name: string) => ({ server: 'Tracker', tool: name, description: `Does ${name}.` })
  vi.mocked(getTaskTools).mockResolvedValue({
    tools: [tool('create_issue'), tool('delete_issue')],
    problems: { Offline: 'it could not be reached' },
  })
  // It was allowed before, but the server doesn't have it any more.
  const allow = [{ server: 'Tracker', tool: 'create_issue' }, tool('gone')]
  const tasks = tasksOf(task({ servers: ['Tracker', 'Offline'], allow }))
  const { host, toggle, press } = await strip(tasks)
  await toggle()
  expect(tasks.turnOn).not.toHaveBeenCalled()
  expect(host.querySelector('[role=alert]')!.textContent).toBe(
    'Offline can’t be used now: it could not be reached.',
  )
  const boxes = [...host.querySelectorAll<HTMLInputElement>('.task-tools input')]
  expect(boxes.map((box) => box.checked)).toEqual([true, false])
  await press('Turn on')
  expect(tasks.turnOn).toHaveBeenCalledWith(tasks.list[0], [tool('create_issue')])
})

it('turns nothing on before it knows what the servers can do', async () => {
  vi.mocked(getTaskTools).mockRejectedValueOnce(new Error('No connection')).mockResolvedValue({ tools: [] })
  const tasks = tasksOf(task({ servers: ['Tracker'] }))
  const { host, toggle, press } = await strip(tasks)
  await toggle()
  expect(host.querySelector('[role=alert]')!.textContent).toBe('No connection')
  expect(host.querySelector('footer')!.textContent).toBe('Try again')
  await press('Try again')
  expect(tasks.turnOn).toHaveBeenCalledWith(tasks.list[0], [])
})

it('turns a task on without a question if its servers only read', async () => {
  vi.mocked(getTaskTools).mockResolvedValue({ tools: [] })
  const tasks = tasksOf(task({ servers: ['Tracker'] }))
  const { toggle } = await strip(tasks)
  await toggle()
  expect(tasks.turnOn).toHaveBeenCalledWith(tasks.list[0], [])
})

it('asks nothing if the owner wants that', async () => {
  const allow = [
    { server: 'Tracker', tool: 'create_issue' },
    { server: 'Gone', tool: 'x' },
  ]
  const tasks = { ...tasksOf(task({ servers: ['Tracker'], allow })), askFirst: false }
  const { toggle } = await strip(tasks)
  await toggle()
  expect(getTaskTools).not.toHaveBeenCalled()
  expect(tasks.turnOn).toHaveBeenCalledWith(tasks.list[0], [allow[0]])
})

it('sends the owner to a task in the list that they have not agreed to yet', async () => {
  const open = vi.fn()
  const tasks = tasksOf(
    task({ id: 'known', known: true }),
    task({ id: 'new' }),
    task({ id: 'changed', on: true, paused: 'changed' }),
  )
  const { host } = await show(<TaskList {...{ tasks, vault, open }} onCreated={vi.fn()} close={vi.fn()} />)
  const rows = [...host.querySelectorAll('.task-row')]
  expect(rows.map((row) => !!row.querySelector('[role=switch]'))).toEqual([true, false, false])
  for (const row of rows.slice(1))
    await act(async () => row.querySelector<HTMLButtonElement>('.task-actions button')!.click())
  expect(open.mock.calls).toEqual([['new'], ['changed']])
  expect(tasks.turnOn).not.toHaveBeenCalled()
})

it('says only that an automation has no schedule when the server said so', async () => {
  const entries = [{ id: 'draft', path: 'Automations/Draft.md', kind: 'note' } as Entry]
  const words = async (known: boolean) => {
    const tasks = { ...tasksOf(), known }
    const { host } = await show(
      <TaskList
        {...{ tasks, vault: { ...vault, entries }, open: vi.fn() }}
        onCreated={vi.fn()}
        close={vi.fn()}
      />,
    )
    return host.querySelector('.task-row')!.textContent
  }
  expect(await words(true)).toBe('DraftNot scheduled yetEdit')
  expect(await words(false)).toBe('DraftEdit')
})

it('links the pages that the last run wrote, but not the page of the task again', async () => {
  const page = (path: string, deleted = false) => ({ id: path, path, kind: 'note', deleted }) as Entry
  const paths = ['Today.md', 'Daily/Mon.md', 'Daily/Tue.md', 'Daily/Wed.md', 'Daily/Thu.md']
  const entries = [...paths.map((path) => page(path)), page('Daily/Gone.md', true)]
  const all = { entries, at: (path: string) => entries.find((one) => one.path === path) } as Vault
  const last = (...pages: string[]) => ({ at: new Date().toISOString(), text: 'Done.', pages })
  const links = async (fields: Partial<Task>) => {
    const tasks = tasksOf(task({ on: true, ...fields }))
    const { host } = await show(
      <TaskList {...{ tasks, vault: all, open: vi.fn() }} onCreated={vi.fn()} close={vi.fn()} />,
    )
    return {
      text: host.querySelector('[role=status]')!.textContent.split(' · ').at(-1),
      links: [...host.querySelectorAll('a')].map((link) => link.getAttribute('href')),
    }
  }
  const [, mon, tue, wed, thu] = paths
  expect(await links({ writes: 'Daily', last: last(mon, 'Daily/Gone.md') })).toEqual({
    text: 'wrote Mon',
    links: ['/n/Daily%2FMon.md'],
  })
  const many = await links({ writes: 'Daily', last: last(mon, tue, wed, thu) })
  expect([many.text, many.links.length]).toEqual(['wrote Mon, Tue, Wed and 1 more', 3])
  expect((await links({ last: last('Today.md') })).links).toEqual([])

  const id = '00000000-0000-4000-8000-00000000abcd'
  entries.push({ ...entries[0], id, path: 'Daily/Fri.md' })
  expect((await links({ last: last(id) })).links).toEqual([pageAddress(entries.at(-1)!, entries)])

  // The page can have its accents in another form than the prompt.
  entries.push({ ...entries[0], id: 'own', path: 'U\u0308bung.md' })
  expect((await links({ writes: '\u00dcbung.md', last: last('own') })).links).toEqual([])
})

it('shows below an answer the tasks that it wrote', async () => {
  const tasks = tasksOf(task(), task({ id: 'other', path: 'Automations/Other.md' }))
  const { host, press } = await show(
    <TaskCards {...{ tasks, vault }} paths={['Automations/Open tasks.md']} open={vi.fn()} />,
  )
  expect(host.querySelectorAll('.task-card')).toHaveLength(1)
  await press('Turn on')
  expect(tasks.turnOn).toHaveBeenCalledWith(tasks.list[0], [])

  const on = await show(
    <TaskCards
      {...{ vault }}
      tasks={tasksOf(task({ on: true }))}
      paths={['Automations/Open tasks.md']}
      open={vi.fn()}
    />,
  )
  expect(on.button('Turn on')).toBeUndefined()
})

it('says below an answer why an automation is paused, and shows it before it goes on', async () => {
  const open = vi.fn()
  const card = async (fields: Partial<Task>) => {
    const tasks = tasksOf(task({ on: true, ...fields }))
    return show(<TaskCards {...{ tasks, vault, open }} paths={['Automations/Open tasks.md']} />)
  }
  const changed = await card({ paused: 'changed' })
  expect(changed.host.textContent).toContain('something other than you changed this automation')
  expect(changed.button('Turn on')).toBeUndefined()
  await changed.press('Review')
  expect(open).toHaveBeenCalledWith('Automations/Open tasks.md')

  const failed = await card({ paused: 'failed', last: { at: '', text: 'No credit.', failed: true } })
  expect(failed.host.querySelector('.task-warning')!.textContent).toBe(
    'Paused after it failed several times. No credit.',
  )
})
