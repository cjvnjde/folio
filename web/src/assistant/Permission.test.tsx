// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { ChatMessage, ServerCall } from '../api'
import { Activity, Messages } from './Messages'
import { workspace } from './testing'
import { render } from './testingDom'

it('asks the owner before a server may change something, without taking the focus', async () => {
  const answer = vi.fn()
  const sent = '{\n  "title": "<b>Paint</b>"\n}'
  const chat = (error?: string) => {
    const question = { id: 'c1', server: 'Tracker', tool: 'create_issue', arguments: sent, error, answer }
    const user: ChatMessage = { id: 'q', author: 'user', text: 'Go', at: '' }
    return <Activity pending={{ user, controller: new AbortController(), ai: true, question }} />
  }
  const { host, button, update } = await render(chat())
  expect(host.querySelector('.ai-permission-title')!.textContent).toBe('Allow Tracker to run create_issue?')
  expect(host.querySelector('pre')!.textContent).toBe(sent)
  expect(document.activeElement).toBe(document.body)

  await act(async () => button('Allow').click())
  expect(answer.mock.calls).toEqual([[true]])
  // One answer is enough, unless it did not get through.
  expect(button('Don’t allow').disabled).toBe(true)
  await update(chat('Offline.'))
  await act(async () => button('Don’t allow').click())
  expect(answer.mock.lastCall).toEqual([false])
})

it('shows below an answer which tools it is based on', async () => {
  const { doc, options } = workspace()
  options.session.ai.servers = [{ name: 'Tracker', host: 'tracker.example' }]
  const call = (tool: string, status: ServerCall['status']): ServerCall => ({
    server: 'Tracker',
    tool,
    arguments: '{}',
    status,
  })
  const said = (author: 'user' | 'ai', text: string, calls?: ServerCall[]): ChatMessage => ({
    id: text,
    author,
    text,
    calls,
    at: '',
  })
  const items = [
    said('user', 'Ask @tracker'),
    said('ai', 'Three.', [call('list_issues', 'done'), call('create_issue', 'declined')]),
    said('ai', 'Nothing.', [call('create_issue', 'declined')]),
    said('ai', 'Hello.'),
  ]
  const { host } = await render(<Messages chat {...{ doc, options, items }} />)
  expect(host.querySelector('.ai-server')!.textContent).toBe('@tracker')
  const [used, declined, ...others] = host.querySelectorAll('.ai-calls')
  expect(used.querySelector('summary')!.textContent.trim()).toBe('Used Tracker')
  expect([...used.querySelectorAll('li')].map((li) => li.textContent.trim())).toEqual([
    'list_issues',
    'create_issue Not allowed',
  ])
  expect(declined.querySelector('summary')!.textContent.trim()).toBe('Tracker not used')
  expect(others).toEqual([])
})
